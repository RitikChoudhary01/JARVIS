---
name: integrations-communication
description: Protocols and API integration patterns for communication services including Gmail, Slack, Discord, WhatsApp, and Google Calendar.
---

# Communication & Messaging Integrations Skill

This skill defines integration standards, webhook specifications, and message formatting rules for email and instant messaging platforms.

---

## 1. Gmail & Email Automation

- **Authentication**: Use OAuth2 user consent or Service Account authorization for Gmail API.
- **Drafting & Sending**:
  - Format emails with clean HTML structure and plain-text fallback.
  - Require explicit human confirmation before sending emails to external recipients.
- **IMAP / Polling**: Filter unread messages using specific query criteria (`is:unread label:inbox`).

---

## 2. Slack & Discord Webhooks / Bots

### Webhook Messaging
- Use structured Block Kit layout for Slack messages and Rich Embed objects for Discord.
- Include action buttons, status badges, and timestamp footers.

### Bot Events
- Handle incoming events asynchronously to respond within platform timeout windows (< 3 seconds).

---

## 3. WhatsApp Messaging Integration

- Use official Meta WhatsApp Business API or Twilio API for WhatsApp integration.
- Comply with template messaging requirements for business-initiated conversations.

---

## 4. Google Calendar Scheduling

- Support event creation, availability querying, and meeting reminder triggers.
- Automatically handle timezone conversions (UTC to User Local Time) when scheduling events.
