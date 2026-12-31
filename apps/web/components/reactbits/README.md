# React Bits components

This folder holds animated React components copied from [React Bits](https://github.com/DavidHDev/react-bits) (MIT + Commons Clause, see `LICENSE.md`).

The web app uses plain CSS, not Tailwind. Use the **TS-CSS** variant of each component. Do not use the `-TW` variants unless the app adds Tailwind.

Included example (needs no extra packages):

- `GradientText` - animated gradient text (loads `GradientText.css`).

## Add a component

1. Find the component at <https://reactbits.dev> (for example `GradientText`).
2. Fetch its source from the registry item JSON, for example <https://reactbits.dev/r/GradientText-TS-CSS.json>.
3. Copy each entry in `files` into a folder here, keeping relative imports and sibling CSS files together:

   ```
   components/reactbits/<Name>/<file>.tsx
   components/reactbits/<Name>/<file>.css   (when the item includes CSS)
   ```

4. If the item lists `dependencies`, add them to the web app from the repo root, for example `pnpm --filter @orbibound-ai/web add gsap @gsap/react`. Many scroll and GSAP components need `gsap`.
5. Import it in your page or component with a relative path, for example from `app/`:

   ```tsx
   import GradientText from '../components/reactbits/GradientText/GradientText';
   ```

Run `pnpm --filter @orbibound-ai/web typecheck` and `pnpm --filter @orbibound-ai/web build` after you add a component.
