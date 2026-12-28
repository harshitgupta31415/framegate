export const config={
  "slug": "framegate",
  "fields": [
    {
      "id": "before",
      "kind": "image",
      "label": "Before image"
    },
    {
      "id": "after",
      "kind": "image",
      "label": "After image"
    },
    {
      "id": "cutoff",
      "label": "Channel threshold",
      "value": 18,
      "kind": "number",
      "min": 0,
      "max": 255,
      "step": 1
    }
  ]
}
