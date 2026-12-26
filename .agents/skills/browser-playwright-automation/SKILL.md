---
name: browser-playwright-automation
description: Web automation, scraping, form filling, authentication state persistence, and Playwright execution patterns for Python and Node.js.
---

# Browser & Playwright Automation Skill

This skill provides operational rules and reliable code patterns for web browser automation, scraping, and form execution using Playwright.

---

## 1. Setup & Browser Context Best Practices

### Headless & Headed Execution
- Default to headless execution (`headless=True`) for automated background jobs.
- Use headed mode (`headless=False`) during visual debugging or when handling complex CAPTCHA/human verification challenges.

### State & Session Persistence
- Save and reuse browser storage state (`storageState.json`) to retain authentication cookies, local storage, and session tokens across executions.
```python
# Save authentication state
context.storage_state(path="state.json")

# Create context with saved state
context = browser.new_context(storage_state="state.json")
```

---

## 2. Robust Element Selection & Actions

- **Selector Hierarchy**:
  1. Accessibility roles & labels (`page.get_by_role("button", name="Submit")`, `page.get_by_label("Email")`).
  2. Test IDs (`page.get_by_test_id("login-submit")`).
  3. CSS / Text content fallback (`page.locator("button:has-text('Log In')")`).
  4. Avoid rigid XPath selectors (`/html/body/div[2]/div[1]/...`).

- **Auto-Waiting**: Rely on Playwright's built-in actionability checks instead of hardcoded sleep timers (`time.sleep()`).
- Use `expect(locator).to_be_visible()` for explicit assertions.

---

## 3. Web Scraping & Form Automation

- Set explicit user-agent strings and viewport dimensions to mimic real browsers.
- Handle dynamic content loading with `page.wait_for_selector()` or `page.wait_for_response()`.
- Wrap form submit actions in try-except blocks to capture screenshot artifacts on failure (`page.screenshot(path="error.png")`).
