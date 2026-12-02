# Qoder UI acceptance evidence

Captured December 2, 2026 from the production demo build of this local working
tree. The preview uses synthetic in-memory data on loopback, not the installed
Kanna backend, real account status or user projects. Source baseline remains in
`../README.md`; its original screenshots and checksums are unchanged.

## Observed controls

- Six equal-width provider segments fit the existing 288px popover. Each target
  measured about 46.33px by 36px; existing 12px surface radius, Body typography,
  neutral theme colors and monochrome icons remain.
- Qoder exposes only the model row in the cold-start demo catalog (`CLI Default`),
  not unsupported effort or bypass controls.
- Desktop light/dark and emulated mobile 390x844 light/dark were inspected.
  At 360x800, the picker spans x=59 through x=347; no horizontal page overflow.
- ArrowLeft changes Qoder to Pi; ArrowRight returns to Qoder. Existing global
  focus-ring suppression remains a baseline limitation, not a new accessibility
  approval. Selected state remains visible.
- Providers settings includes Qoder account and Qoder Defaults using existing
  shared rows. Account connection indicators in this demo are synthetic.

PNG files cover desktop/mobile picker controls and desktop provider settings.
`acceptance.json` records measurements. Verify artifacts with:

```sh
cd docs/design-baseline/qoder-acceptance
shasum -a 256 -c SHA256SUMS
```

## Limits

Light/dark checks used temporary root-class previews; mobile used CDP viewport
emulation. These do not establish persisted theme settings, physical-device
behavior or a complete browser-to-Qoder backend round trip. Authenticated native
adapter smoke tests and automated permission/attachment tests are separate.

The final demo build was refreshed after shared live-stream and attachment guards
changed; provider styling was not changed by those fixes. A synthetic PNG upload
was attempted in the final demo, but its backend rejects uploads as outside demo
scope. No browser end-to-end image-rejection PASS is claimed. The synthetic draft
was cleared by reloading the demo; no prompt was sent.

Final full-suite runs were not wholly green: unchanged terminal Ctrl+C and
orchestration timing tests failed in broad runs, then passed in isolation.
Focused provider/shared-stream regressions and the production build check passed.
