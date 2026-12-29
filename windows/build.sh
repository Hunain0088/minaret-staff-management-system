#!/usr/bin/env bash
# Builds the ready-to-run Windows folder. Needs: the Windows builds of Node 22 and PostgreSQL 17 unpacked in $1 (see docs/WINDOWS.md), and the target folder as $2.
set -euo pipefail
src=$(cd "$1" && pwd); out=$2; root=$(cd "$(dirname "$0")/.." && pwd)
rm -rf "$out"; mkdir -p "$out/app/node" "$out/app/pgsql/bin"
(cd "$root/backend" && npm run build >/dev/null); (cd "$root/frontend" && npm run build >/dev/null)
cp "$root"/windows/*.cmd "$out/"; cp "$root/windows/READ-ME-FIRST.txt" "$out/"; cp -r "$root/windows/app-windows" "$out/app/windows"
cp -r "$root/frontend/dist" "$out/app/web"
mkdir "$out/app/backend"; cp -r "$root/backend/dist" "$root/backend/assets" "$root/backend/package.json" "$root/backend/package-lock.json" "$out/app/backend/"; mkdir "$out/app/backend/prisma"; cp -r "$root/backend/prisma/migrations" "$out/app/backend/prisma/"
(cd "$out/app/backend" && npm ci --omit=dev --ignore-scripts --os=win32 --cpu=x64 --no-audit --no-fund --silent)
nm="$out/app/backend/node_modules"
# The migration tool and its helpers are not used here; the launcher applies the migrations itself.
rm -rf "$nm/prisma" "$nm/.bin" "$nm"/@prisma/{engines,engines-version,fetch-engine,get-platform,dev,studio-core,config,query-plan-executor,streams-local} "$nm"/{mysql2,effect,typescript,@electric-sql,@hono,hono,chart.js,react,react-dom,@types,elkjs,@visx,fast-check,jiti}
find "$nm/argon2/prebuilds" -mindepth 1 -maxdepth 1 ! -name 'win32-x64' -exec rm -rf {} +
find "$nm" \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.md' -o -name '*.markdown' \) -delete
# Only the PostgreSQL query compiler is loaded.
find "$nm/@prisma/client/runtime" \( -name '*sqlserver*' -o -name '*cockroachdb*' -o -name '*mysql*' -o -name '*sqlite*' -o -name '*_small_*' -o -name '*edge*' \) -delete
find "$nm" -type d \( -name test -o -name tests -o -name docs -o -name example -o -name examples -o -name .github \) -prune -exec rm -rf {} +
find "$out/app/backend/dist" -name '*.map' -delete
cp "$src/nodejs/node.exe" "$out/app/node/"; cp "$src/nodejs/LICENSE" "$out/app/node/LICENSE.txt" 2>/dev/null || true
pg="$out/app/pgsql"; L=postgresql/Library; Q=libpq/Library
for x in initdb pg_ctl postgres pg_dump pg_restore psql pg_isready; do cp "$(ls "$src/$L/bin/$x.exe" "$src/$Q/bin/$x.exe" 2>/dev/null | head -1)" "$pg/bin/"; done
cp -r "$src/$Q/lib" "$pg/lib"; cp -r "$src/$Q/share" "$pg/share"; rm -rf "$pg"/lib/{pkgconfig,pgxs} "$pg"/share/{doc,man}; find "$pg/lib" \( -name '*.lib' -o -name '*.a' \) -delete
for p in libpq icu krb5 openssl libxml2 libxml2-16 libiconv liblzma libzlib libxslt lz4-c zstd; do find "$src/$p" -path '*Library/bin/*.dll' -exec cp {} "$pg/bin/" \;; done
for p in vc14_runtime; do find "$src/$p" -name '*.dll' -exec cp {} "$pg/bin/" \;; done
rm -f "$pg"/bin/{icutu,icutest,icuio}*.dll "$pg"/bin/legacy.dll
date -u +%Y%m%d%H%M%S > "$out/app/build.txt"
echo "Longest path inside: $(cd "$out" && find . | awk '{print length}' | sort -n | tail -1)"; du -sh "$out"
