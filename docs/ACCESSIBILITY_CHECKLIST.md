# ChangeLens Accessibility Checklist

## Automated checks (local, no new dependency)

Run in `static/hello-world`:

```powershell
$env:CI = 'true'
npm test -- --watchAll=false
```

`src/utils/accessibility.test.js` provides lightweight checks that run in
the existing CRA/Jest setup without adding an accessibility package:

- Source scan of every non-test JSX file:
  - every `<button>` declares `type`,
  - every `<img>` has `alt`,
  - every `<input>`, `<select>` and `<textarea>` has an accessible name via
    `aria-label`/`aria-labelledby`, an associated `htmlFor` label, or a
    wrapping `<label>`,
  - click handlers are on native interactive elements; custom clickable
    elements must expose `role`, `tabIndex` and `onKeyDown`.
- DOM tests:
  - tablist/tab roles, `aria-selected`, `aria-controls`, roving `tabIndex`,
    ArrowRight tab change and focus movement;
  - confirmation dialog `role="alertdialog"`, accessible name, focus moves to
    the dialog, Escape cancels and buttons are named;
  - proof list hides unopenable proof without exposing its name/reference and
    labels external links as unchecked.

Current local automated result (this branch): **8 frontend suites,
31 tests pass**, including the accessibility checks; the CRA production
build passes.

Automated source checks cannot prove rendered contrast, screen-reader
announcement quality, zoom/reflow or real Jira iframe behaviour. Those remain
manual checks below and are `LIVE VERIFICATION REQUIRED` until observed in a
real browser/screen reader against an authorized deployment.

## Manual checklist

### Keyboard and focus

- [ ] Every interactive control is reachable with Tab/Shift+Tab in a logical
      visual order.
- [ ] Native buttons are activated with Enter/Space; links with Enter.
- [ ] No keyboard trap inside the Jira issue panel iframe.
- [ ] Tab navigation responds to ArrowLeft, ArrowRight, Home and End and moves
      focus to the newly selected tab.
- [ ] Confirmation dialogs receive focus on open, close with Escape when not
      busy, and return focus to the trigger (verify in live panel).
- [ ] Graph controls (filters, theme, expand/collapse, fullscreen, Fit view,
      inspector close) are operable from the keyboard; the canvas has an
      accessible alternative inspector/filter view for entity details.
- [ ] Owner picker search, options and close/cancel controls are usable by
      keyboard.
- [ ] Focus indicator remains visible in light/dark themes and with Atlassian
      tokens.

### Forms and labels

- [ ] Every input/select/textarea announces its purpose (attribute, field
      label, section context) in the screen reader.
- [ ] Checkboxes/radios have readable group names; proof type/reference
      controls are announced.
- [ ] Required fields and validation errors are announced (`role="alert"` /
      `role="status"`) and errors are associated with the relevant field.
- [ ] Disabled/busy states are conveyed visually and to assistive technology
      (e.g. `aria-busy`, disabled controls, loading status text).
- [ ] Dismiss buttons ("Dismiss", "Close inspector", "Remove proof") have
      discernible accessible names beyond symbol glyphs.

### Screen reader and live regions

- [ ] Loading, refreshing, success notices and errors are announced politely
      or assertively as appropriate (`role="status"`/`role="alert"`).
- [ ] Decorative status dots, chevrons, spinners and icons are hidden
      (`aria-hidden="true"`) and do not add noise.
- [ ] Headings and section regions (Overview, Release confidence, Mitigation
      plan, Verification, Knowledge retention, Evidence sections, Governance
      filters) form a sensible reading order.
- [ ] Hidden proof is announced as "A proof you cannot open" without its
      title, key, page ID or URL.
- [ ] External proof links are announced as not checked by ChangeLens.

### Visual and responsive

- [ ] Text/background contrast meets WCAG AA for normal text and UI controls
      in light and dark themes.
- [ ] Colour is never the only cue for severity, status, selected tab/filter
      or required/error state; labels/icons/text accompany tones.
- [ ] Panel remains usable at 200% zoom and narrow Jira side-panel widths
      (medium viewport) without horizontal page scrolling or clipped controls.
- [ ] Long issue/action/proof names wrap or truncate without hiding the
      control's accessible name.
- [ ] Motion/animations respect user preferences where applicable; no
      essential information is conveyed only by animation.
- [ ] Graph canvas text/labels remain legible and overlays do not rely on
      colour alone (legend/inspector text present).

### Jira panel integration

- [ ] The panel does not steal focus from Jira on initial load.
- [ ] Refresh/error states keep the previous snapshot visible with a status
      message rather than replacing the whole panel unexpectedly.
- [ ] Jira native theme colours/tokens are respected in the Custom UI iframe.
- [ ] The panel works with the Jira issue view keyboard shortcuts and does
      not intercept them when focus is outside the panel.
