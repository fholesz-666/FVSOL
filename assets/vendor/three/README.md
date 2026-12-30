three.js r188 – jen části, které potřebuje 3D prohlížeč v Kanceláři (`assets/admin/model.js`).

Sestaveno z balíčku `three@0.188.0`: soubor `entry.js` s `export { … } from "three"` (seznam je v importu v `model.js`)
a `OrbitControls` z `three/examples/jsm/controls/OrbitControls.js`, pak
`npx esbuild@0.28.2 entry.js --bundle --format=esm --minify --target=safari15 --legal-comments=inline --outfile=three.js`.
