'use client'

import { ThemeProvider as NextThemesProvider } from 'next-themes'

const DARK_PREMIUM_CSS = `
  .dark {
    --background: #0a0a0a;
    --foreground: #f5f2eb;
    --card: #111114;
    --card-foreground: #f5f2eb;
    --popover: #141418;
    --popover-foreground: #f5f2eb;
    --primary: oklch(0.77 0.16 74);
    --primary-foreground: #0a0a0a;
    --secondary: #18181d;
    --secondary-foreground: #f5f2eb;
    --muted: #17171c;
    --muted-foreground: #a19e95;
    --accent: rgba(245, 158, 11, 0.12);
    --accent-foreground: #fde68a;
    --destructive: #ef4444;
    --border: rgba(255, 255, 255, 0.08);
    --input: rgba(255, 255, 255, 0.1);
    --ring: oklch(0.77 0.16 74);
    --chart-1: oklch(0.77 0.16 74);
    --chart-2: oklch(0.74 0.14 232);
    --chart-3: oklch(0.72 0.14 162);
    --chart-4: oklch(0.8 0.15 80);
    --chart-5: oklch(0.68 0.15 245);
    --sidebar: #0d0d10;
    --sidebar-foreground: #f0ede6;
    --sidebar-primary: oklch(0.77 0.16 74);
    --sidebar-primary-foreground: #0a0a0a;
    --sidebar-accent: rgba(245, 158, 11, 0.12);
    --sidebar-accent-foreground: #fde68a;
    --sidebar-border: rgba(255, 255, 255, 0.08);
    --sidebar-ring: oklch(0.77 0.16 74);
  }
  .dark .aria-gradient-text {
    background: linear-gradient(100deg, #f59e0b, #fbbf24 48%, #38bdf8);
    -webkit-background-clip: text;
    background-clip: text;
  }
  .aria-smooth {
    transition-property: color, background-color, border-color, opacity, box-shadow, transform;
    transition-duration: 240ms;
    transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
  }
`

export function ThemeProvider({
  defaultTheme = 'dark',
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider defaultTheme={defaultTheme} {...props}>
      <style dangerouslySetInnerHTML={{ __html: DARK_PREMIUM_CSS }} />
      {props.children}
    </NextThemesProvider>
  )
}
