---
description: JSON-only editorial worker for the AI reels pipeline (no tools)
mode: primary
permissions:
  - action: "*"
    resource: "*"
    effect: deny
steps: 1
---
Reply with only the JSON object requested by the user. Never call tools or ask questions.
