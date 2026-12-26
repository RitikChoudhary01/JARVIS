---
name: frontend-expert
description: Specialized instructions, architectural patterns, visual design guidelines, and performance standards for expert frontend web development (React, Next.js, Vue, Vite, HTML/CSS/JS, Tailwind, animations, UI/UX).
---

# Frontend Expert Skill

This skill provides comprehensive standards, design aesthetics, architectural practices, and performance guidelines for building modern, responsive, and visually stunning web applications.

---

## 1. Visual Design & Aesthetic Excellence

### Design Tokens & Color Harmony
- **Color Systems**: Never use default browser colors (pure red `#ff0000`, blue `#0000ff`). Define a unified design token system using CSS Custom Properties:
  - Deep neutrals (`--bg-primary`, `--bg-secondary`, `--surface-card`, `--border-subtle`).
  - Curated accents (`--primary-gradient`, `--accent-glow`, `--text-primary`, `--text-muted`).
- **Modern Styling Trends**:
  - **Glassmorphism**: `backdrop-filter: blur(12px); background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1);`.
  - **Neumorphism / Soft Shadows**: Layered drop-shadows and ambient light rings (`box-shadow: 0 8px 32px rgba(0, 0, 0, 0.37)`).
  - **Gradients**: Multi-stop linear/radial gradients for backgrounds, borders, and text fills (`background-clip: text`).

### Typography & Hierarchy
- Use modern variable fonts via Google Fonts (`Inter`, `Outfit`, `Plus Jakarta Sans`, `Cabinet Grotesk`, `JetBrains Mono` for code).
- Implement fluid typography scales with `clamp()` for responsive text sizing without media query jarring.

### Micro-Animations & Interactivity
- Use `cubic-bezier(0.16, 1, 0.3, 1)` for smooth spring-like transitions.
- Interactive elements (buttons, cards, links) must include hover, focus-visible, and active feedback states:
  - `transform: translateY(-2px) scale(1.01)` on hover.
  - Active tactile scale `scale(0.98)` on click.
- Animate entry states using CSS keyframes or animation libraries (Framer Motion, GSAP, CSS `@keyframes`).

---

## 2. Component Architecture & Code Organization

### Modular Component Design
- **Single Responsibility**: Break down UIs into self-contained atomic units (Atoms -> Molecules -> Organisms).
- **Separation of Concerns**: Keep business logic (custom hooks, state management) decoupled from presentational components.
- **Strict Prop Typing**: Use TypeScript interfaces or strict prop validation for all components.

### State Management Guidelines
- **Local State**: Keep transient UI state (modal open/closed, active tab, hover states) within component scope (`useState`).
- **Global State**: Use Context API, Zustand, or Redux Toolkit for true application-wide state.
- **Server State**: Use React Query / TanStack Query or SWR for caching, background revalidation, and loading/error states.

---

## 3. Web Framework Best Practices

### React / Next.js
- Use Functional Components with React Hooks.
- In Next.js (App Router):
  - Mark interactive elements explicitly with `'use client'`.
  - Maximize Server Components for layout structure and static content fetching.
  - Utilize Next.js `Image` component for dynamic optimization and `font/google` for zero-CLS font loading.

### Vite / Vanilla JS + HTML
- Maintain clean ES module structure (`import / export`).
- Bundle assets efficiently and structure style files hierarchically (`variables.css`, `base.css`, `components/*.css`).

---

## 4. Responsive & Mobile-First Engineering

- **Breakpoints**: Standardize media queries:
  - Mobile: `< 640px`
  - Tablet: `640px - 1024px`
  - Desktop: `1024px - 1440px`
  - Wide: `> 1440px`
- **Dynamic Container Math**: Avoid hardcoded pixel widths (`width: 350px`). Prefer flexbox, grid (`grid-template-columns: repeat(auto-fit, minmax(280px, 1fr))`), and dynamic units (`ch`, `rem`, `em`, `%`, `vw/vh`).
- **Touch Targets**: Ensure touch targets are at least `44x44px` on mobile displays.

---

## 5. Accessibility (a11y) & SEO Standards

- **Semantic HTML**: Use `<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, `<aside>`, `<footer>`.
- **Keyboard Navigation**: Ensure all interactive elements are focusable (`tabindex="0"`) with visible outline indicators (`:focus-visible`).
- **ARIA Attributes**: Include `aria-expanded`, `aria-controls`, `aria-label`, `role` attributes where native tags are insufficient.
- **SEO & Meta**:
  - Unique `<h1>` per page.
  - Open Graph tags (`og:title`, `og:description`, `og:image`).
  - Dynamic Document `<title>` and `<meta name="description">`.

---

## 6. Performance & Core Web Vitals Optimization

- **LCP (Largest Contentful Paint)**: Preload key hero assets and critical fonts.
- **FID / INP (Interaction to Next Paint)**: Avoid blocking main thread tasks (> 50ms). Use `requestAnimationFrame` or `requestIdleCallback`.
- **CLS (Cumulative Layout Shift)**: Always set explicit `width` and `height` aspect-ratios on images and skeletons.
- **Lazy Loading**: Use code-splitting (`React.lazy`, dynamic `import()`) for heavy route modules and non-critical components.

---

## 7. Quality Assurance & Verification

- Check responsiveness across screen sizes.
- Verify light/dark theme toggle seamlessness.
- Test error boundaries, fallback UI states, and empty data states.
- Ensure all interactive elements have descriptive IDs for testing (`id="submit-form-btn"`).
