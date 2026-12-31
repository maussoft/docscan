// Fixtures makes what the tests of docscan compare its TypeScript with: photos
// that are made up, and what the Go code of scan4win finds in them and makes
// of them. They go in test/fixtures, which is not kept in the repository:
//
//	go run ./tools/fixtures
//
// It does nothing when the fixtures are newer than the Go code. With -force it
// makes them anyway.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"math"
	"os"
	"path/filepath"
	"time"

	"github.com/maussoft/docscan/internal/demo"
	"github.com/maussoft/docscan/internal/scan"
)

const dir = "test/fixtures"

// picture is a file with the bytes of a bitmap, and its size.
type picture struct {
	File    string `json:"file"`
	W, H, N int
}

type look struct {
	Quad  scan.Quad
	W, H  float64
	Paper string
	DPI   int
	Mode  scan.Mode
	Clean bool
	Edge  bool
	Bits  picture
}

// photo is a photo, the paper that Detect finds in it and the page that
// NewPhoto makes of it.
type photo struct {
	Name  string
	Src   picture
	DPI   int
	Mode  scan.Mode
	Paper string // what is asked for: "" to guess
	Quad  scan.Quad
	Found bool
	Page  look
}

// edit is a page of a photo after something was done with it.
type edit struct {
	Name string
	Do   string // turn, crop, corners, paper, dpi, mode
	Args []float64
	Text string // the paper or the mode
	Page look
}

// sight is what a Watcher saw in a picture of a camera.
type sight struct {
	Frame    picture
	Now      int64 // milliseconds
	Force    bool
	Quad     scan.Quad
	Found    bool
	Progress float64
	Taken    bool
	Picture  *merged
}

type merged struct {
	Bits  picture
	Quad  scan.Quad
	Found bool
}

type watch struct {
	Name   string
	Auto   bool
	Sights []sight
}

type fixtures struct {
	Photos  []photo
	Edits   []edit
	EditOf  string // the photo that the edits are of
	Watches []watch
}

func save(name string, b *scan.Bitmap) picture {
	if err := os.WriteFile(filepath.Join(dir, name), b.Pix, 0o644); err != nil {
		panic(err)
	}
	return picture{name, b.W, b.H, b.N}
}

func lookOf(name string, p *scan.Page) look {
	return look{p.Quad, p.W, p.H, p.Paper, p.DPI, p.Mode, p.Clean, p.Edge, save(name+".page", p.Bits())}
}

// camera is where the corners of a sheet of w by h are on a photo of pw by ph
// that is taken at an angle: tiltX leans the top away, tiltY the right side.
func camera(w, h, pw, ph, tiltX, tiltY, turn, fill float64) scan.Quad {
	f := 0.8 * max(pw, ph)
	var q scan.Quad
	for i, c := range [4][2]float64{{-w / 2, -h / 2}, {w / 2, -h / 2}, {w / 2, h / 2}, {-w / 2, h / 2}} {
		x, y := c[0]*math.Cos(turn)-c[1]*math.Sin(turn), c[0]*math.Sin(turn)+c[1]*math.Cos(turn)
		y, z := y*math.Cos(tiltX), y*math.Sin(tiltX)
		x, z = x*math.Cos(tiltY)+z*math.Sin(tiltY), z*math.Cos(tiltY)-x*math.Sin(tiltY)
		away := f*h/(fill*ph) + z
		q[i] = scan.Point{X: pw/2 + f*x/away, Y: ph/2 + f*y/away}
	}
	return q
}

func flat(w, h int, q scan.Quad, paper, table [3]uint8) *scan.Bitmap {
	b := scan.NewBitmap(w, h, 3)
	back := q.Unmap()
	for y := range h {
		for x := range w {
			colour := table
			if u, v := back(scan.Point{X: float64(x) + 0.5, Y: float64(y) + 0.5}); u >= 0 && v >= 0 && u <= 1 && v <= 1 {
				colour = paper
			}
			copy(b.Pix[(y*w+x)*3:], colour[:])
		}
	}
	return b
}

func upToDate() bool {
	made, err := os.Stat(filepath.Join(dir, "fixtures.json"))
	if err != nil {
		return false
	}
	newer := false
	for _, root := range []string{"internal", "tools/fixtures"} {
		filepath.Walk(root, func(_ string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() && info.ModTime().After(made.ModTime()) {
				newer = true
			}
			return nil
		})
	}
	return !newer
}

func main() {
	force := flag.Bool("force", false, "make the fixtures, also when they are up to date")
	flag.Parse()
	if !*force && upToDate() {
		fmt.Println(dir, "is up to date")
		return
	}
	os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		panic(err)
	}
	var out fixtures

	// Photos of a sheet on a table.
	sheet := func(paper string, points float64) (*scan.Bitmap, scan.Paper) {
		p, _ := scan.PaperOf(paper)
		return demo.Letter("A letter", p.W, p.H, 300, points), p
	}
	add := func(name string, src *scan.Bitmap, dpi int, mode scan.Mode, paper string) *scan.Page {
		q, found := scan.Detect(src)
		page := scan.NewPhoto(src, dpi, mode, paper)
		out.Photos = append(out.Photos, photo{name, save(name+".src", src), dpi, mode, paper, q, found, lookOf(name, page)})
		fmt.Printf("%-22s %4d x %4d  found %-5v paper %-6q %d x %d\n", name, src.W, src.H, found, page.Paper, page.Bits().W, page.Bits().H)
		return page
	}
	var edited *scan.Page
	for _, c := range []struct {
		name         string
		paper        string
		points       float64
		w, h         float64
		tiltX, tiltY float64
		turn, fill   float64
		noise        float64
		dpi          int
		mode         scan.Mode
		ask          string
	}{
		{"a4-straight", "a4", 11, 1500, 2000, 0, 0, 0, 0.75, 4, 150, scan.ModeBW, ""},
		{"a4-tilted", "a4", 11, 1500, 2000, 0.45, 0, 0, 0.75, 4, 150, scan.ModeColor, ""},
		{"a4-both-ways", "a4", 10, 1500, 2000, 0.35, 0.3, 0.1, 0.75, 4, 150, scan.ModeColor, ""},
		{"a4-large-photo", "a4", 12, 3000, 4000, 0.1, -0.1, -0.25, 0.75, 4, 200, scan.ModeGray, ""},
		{"letter-on-its-side", "letter", 11, 2000, 1500, 0.2, 0.1, 1.52, 0.6, 3, 150, scan.ModeColor, ""},
		{"legal", "legal", 11, 1500, 2000, 0.2, 0.1, 0, 0.75, 4, 100, scan.ModeBW, ""},
		{"a5", "a5", 10, 1500, 2000, 0.2, 0.1, 0.05, 0.75, 4, 150, scan.ModeColor, ""},
		{"a4-asked-letter", "a4", 11, 1200, 1600, 0.1, 0.05, 0, 0.7, 2, 150, scan.ModeGray, "letter"},
		{"small-photo", "a4", 11, 420, 500, 0.1, 0, 0.03, 0.8, 2, 100, scan.ModeColor, "a4"},
	} {
		b, p := sheet(c.paper, c.points)
		q := camera(p.W, p.H, c.w, c.h, c.tiltX, c.tiltY, c.turn, c.fill)
		page := add(c.name, demo.Scene(b, int(c.w), int(c.h), q, c.noise, 1), c.dpi, c.mode, c.ask)
		if c.name == "a4-both-ways" {
			edited = page
		}
	}
	{
		b, p := sheet("a4", 11)
		q := camera(p.W, p.H, 1500, 2000, 0.3, -0.2, 0.05, 0.75)
		add("grey-photo", demo.Scene(b, 1500, 2000, q, 4, 2).Gray(), 150, scan.ModeColor, "")
	}
	q := scan.Quad{{X: 420, Y: 180}, {X: 1210, Y: 230}, {X: 1160, Y: 1010}, {X: 380, Y: 960}}
	add("blue-on-wood", flat(1600, 1200, q, [3]uint8{150, 180, 225}, [3]uint8{140, 100, 60}), 150, scan.ModeColor, "")
	add("white-on-light-grey", flat(1600, 1200, q, [3]uint8{250, 250, 250}, [3]uint8{216, 215, 212}), 150, scan.ModeColor, "")
	add("envelope-on-white", flat(1600, 1200, q, [3]uint8{178, 150, 112}, [3]uint8{240, 240, 238}), 150, scan.ModeColor, "a5")
	away := scan.Quad{{X: -90, Y: -90}, {X: -50, Y: -90}, {X: -50, Y: -50}, {X: -90, Y: -50}}
	add("table", demo.Scene(scan.NewBitmap(3, 3, 3), 1600, 1200, away, 4, 1), 150, scan.ModeColor, "")
	add("only-the-sheet", demo.Letter("A letter", 210/25.4, 297/25.4, 150, 11), 150, scan.ModeColor, "")
	add("black", scan.NewBitmap(900, 700, 3), 150, scan.ModeBW, "")

	// What can be done with a page.
	out.EditOf = "a4-both-ways"
	change := func(name, do string, args []float64, text string, p *scan.Page) {
		out.Edits = append(out.Edits, edit{name, do, args, text, lookOf("edit-"+name, p)})
	}
	change("turn-right", "turn", []float64{1}, "", edited.Turn(true))
	change("turn-left", "turn", []float64{0}, "", edited.Turn(false))
	change("crop", "crop", []float64{100, 200, 900, 1300}, "", edited.Crop(image.Rect(100, 200, 900, 1300)))
	change("crop-past-the-side", "crop", []float64{-50, 600, 5000, 1100}, "", edited.Crop(image.Rect(-50, 600, 5000, 1100)))
	moved := edited.Quad
	moved[0].X += 60
	moved[1].Y += 45
	moved[2].X -= 80
	corners := []float64{}
	for _, p := range moved {
		corners = append(corners, p.X, p.Y)
	}
	change("corners", "corners", corners, "", edited.SetCorners(moved, ""))
	change("corners-letter", "corners", corners, "letter", edited.SetCorners(moved, "letter"))
	change("paper-a5", "paper", nil, "a5", edited.SetPaper("a5"))
	change("dpi-300", "dpi", []float64{300}, "", edited.SetDPI(300))
	change("mode-bw", "mode", nil, "bw", edited.SetMode(scan.ModeBW))
	change("mode-gray", "mode", nil, "gray", edited.SetMode(scan.ModeGray))

	// A camera: a sheet that is put down, lies still with the small movements
	// of a hand, is taken, and goes. And a picture that is asked for when
	// there is no paper.
	const fw, fh = 960, 540
	text := demo.Letter("Page 1 of the report", 210/25.4, 297/25.4, 150, 11)
	frame := func(t float64, seed uint64) *scan.Bitmap {
		gone := 0.0 // how far the sheet is from its place
		if t < 0.6 {
			gone = 0.6 - t
		} else if t > 4.2 {
			gone = t - 4.2
		}
		dx, dy := gone*900+0.9*math.Sin(t*5), 0.8*math.Cos(t*3.7)
		q := scan.Quad{{X: 339, Y: 34}, {X: 634, Y: 43}, {X: 664, Y: 504}, {X: 297, Y: 490}}
		for i := range q {
			q[i].X += dx
			q[i].Y += dy
		}
		return demo.Scene(text, fw, fh, q, 3, seed)
	}
	start := time.Unix(1000, 0)
	run := func(name string, auto bool, steps int, step time.Duration, forceAt int, picture func(i int) *scan.Bitmap) {
		w := scan.Watcher{Auto: auto}
		one := watch{Name: name, Auto: auto}
		for i := range steps {
			now := start.Add(time.Duration(i) * step)
			b := picture(i)
			if i == forceAt {
				w.Force(now)
			}
			s := w.Look(b, now)
			seen := sight{Frame: save(fmt.Sprintf("%s-%02d.src", name, i), b), Now: now.Sub(start).Milliseconds() + 1,
				Force: i == forceAt, Quad: s.Quad, Found: s.Found, Progress: s.Progress, Taken: s.Taken}
			if s.Picture != nil {
				bits, q, found := s.Picture()
				seen.Picture = &merged{save(fmt.Sprintf("%s-%02d.merged", name, i), bits), q, found}
				fmt.Printf("%-22s picture at step %d: %d x %d, found %v\n", name, i, bits.W, bits.H, found)
			}
			one.Sights = append(one.Sights, seen)
		}
		out.Watches = append(out.Watches, one)
	}
	run("camera", true, 38, 130*time.Millisecond, -1, func(i int) *scan.Bitmap {
		return frame(float64(i)*0.13, uint64(i+1))
	})
	run("camera-by-hand", false, 16, 130*time.Millisecond, 5, func(i int) *scan.Bitmap {
		return frame(1.5+float64(i)*0.13, uint64(i+100))
	})
	run("camera-no-paper", true, 16, 130*time.Millisecond, 2, func(i int) *scan.Bitmap {
		return demo.Scene(scan.NewBitmap(3, 3, 3), fw, fh, away, 3, uint64(i+200))
	})

	data, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fixtures.json"), data, 0o644); err != nil {
		panic(err)
	}
}
