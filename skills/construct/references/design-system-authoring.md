# The design documents (`design/`)

Rendered at `--level complex`, unless `--no-design`. They come from the `design` block of `SRD.json`: edit it there, then `render --from-srd`. The scaffold is generic.

- **Tokens** (`tokens`): replace the neutral values with those of the product, with a reason and, for text colours, the contrast ratio. Then set `"tokensAuthored": true` in `design`: the warning goes away. All six categories must stay: color, typography, spacing, radius, elevation, motion. `design/design-tokens.json` can be imported by the app.
- **Components, screens, flows**: remove those the product does not need, add the missing ones, and check the requirements each one names; an unknown id fails `check`. Cover the empty, loading and error states. Give each must-have flow its failure path.
- **Accessibility**: the standard comes from `design.accessibilityTarget` in the brief, else from one named in the compliance or priorities, else WCAG 2.2 AA. Write criteria for this product, as testable as the others, and keep them consistent with the usability and accessibility requirements.
- **Principles and voice**: from the value proposition and the tone in the brief.

Example of a token with its reason: `color.fg #1B2A41`, "ink; 12.6:1 on the paper background".
