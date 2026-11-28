---
depends_on: []
state: pending
---

# Replace whitespace with hyphens in `slugify`

## Outcome

`slugify` turns text with spaces into a hyphenated slug.

## Required behavior

- `slugify` replaces each run of whitespace with one hyphen.

## Boundary

- May change: `slug.py` and `test_slug.py`.
- Must preserve: lowercasing.

## Acceptance

- `slugify("Hello World")` returns `"hello-world"`.
- `slugify("a  b")` returns `"a-b"`.
