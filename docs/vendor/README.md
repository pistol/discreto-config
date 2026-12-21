tinfoil-1.4.0.js is the Tinfoil JS SDK (npm tinfoil@1.4.0), SecureClient only,
bundled so the page loads no third-party script. Rebuild:

    npm install tinfoil@1.4.0 esbuild@0.24
    echo 'export { SecureClient } from "tinfoil";' > entry.js
    npx esbuild entry.js --bundle --format=esm --platform=browser --target=es2022 \
      --minify --legal-comments=none --external:zlib --outfile=tinfoil-1.4.0.js

zlib is external because the SDK only imports it when DecompressionStream is
missing, which never happens in current browsers.

Local patch (Dec 21, 2026): the SNP firmware floor check. SDK 1.4.0 compared the firmware
build number on its own, but AMD restarts the build counter at each new API version, so a
host updated to newer firmware failed with "Current SNP firmware build number 4 is less than
minimum required 21". The bundle now compares major, minor and build together, as
@tinfoilsh/verifier 2.x does (checkVersion). The floor is unchanged: 1.55 build 21.
Reapply it after a rebuild until the move to tinfoil-js 2.x; tests/web/snp-firmware.test.mjs
fails if it is missing.
