#!/bin/bash
#
# sudo apt install chromium ffmpeg imagemagick poppler-utils
#
# Releases docscan to the website of Maussoft:
#
#   ./release.sh            # to ../maussoft-site
#   ./release.sh ~/site     # to a checkout of the site somewhere else
#
# The script builds docscan from nothing, runs the tests ("npm test" and
# "npm run e2e" in README.md, which need Go and the programs above), and puts
# the folder web in the place of static/docscan of the site. Hugo takes it from
# there as it is, so it becomes https://www.maussoft.com/docscan/. A file that
# is not in web any more is gone from the site as well.
#
# Then it checks that the site builds (when Hugo is installed here), commits
# that folder in the site, and only that folder, and pushes
# the branch that the site is on to its git remote "production", which puts
# the site online. Commits of the site that were not pushed there yet go
# along. Nothing is pushed to GitHub (origin).
set -e
cd "$(dirname "$0")"

site=${1:-../maussoft-site}
if [ ! -f "$site/hugo.toml" ] || [ ! -d "$site/static" ]; then
	echo "no checkout of the site at $site" >&2
	echo "usage: $0 [folder of maussoft-site]" >&2
	exit 1
fi
if ! git -C "$site" remote get-url production >/dev/null 2>&1; then
	echo "the site at $site has no git remote \"production\"" >&2
	exit 1
fi
branch=$(git -C "$site" branch --show-current)
if [ -z "$branch" ]; then
	echo "the site at $site is not on a branch" >&2
	exit 1
fi
target=$site/static/docscan

version=$(grep -oP "(?<=version = ')[^']+" src/app/version.ts)
echo "Releasing docscan $version to $target"

[ -d node_modules ] || npm ci

# What an older build left behind is not released: a script of a file that
# is gone would be kept on every device.
rm -rf web/js web/sw.js

npm test
node scripts/e2e.mjs

rm -rf "$target"
cp -r web "$target"

# The site has to build with what goes online. When it does not, the server
# keeps the site of before and only tells so in what it answers to the push.
if command -v hugo >/dev/null 2>&1; then
	built=$(mktemp -d)
	if ! hugo --quiet --source "$site" --destination "$built"; then
		rm -rf "$built"
		echo "the site at $site does not build: nothing is committed or pushed" >&2
		exit 1
	fi
	rm -rf "$built"
fi

# Other changes in the site stay as they are: they are not committed here.
git -C "$site" add --all -- static/docscan
if git -C "$site" diff --cached --quiet -- static/docscan; then
	echo "static/docscan of the site is this docscan already: nothing to commit"
else
	git -C "$site" commit --quiet -m "Release docscan $version" -- static/docscan
fi

echo "Pushing $branch of the site to production:"
git -C "$site" log --oneline "production/$branch..HEAD" 2>/dev/null || true
git -C "$site" push production "$branch"

echo
echo "docscan $version is released"
