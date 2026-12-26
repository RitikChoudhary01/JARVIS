'use client'

/**
 * ChatGPT-style streaming printer. Deltas from the model land in a target
 * buffer; a requestAnimationFrame loop reveals them at a steady, adaptive
 * pace, so her reply prints continuously - smooth, never jumpy, catching
 * up when the model races ahead and draining promptly once it finishes.
 */
export class StreamPrinter {
  private target = ''
  private shown = 0
  private finished = false
  private raf: number | null = null
  private lastT = 0
  private drainResolve: (() => void) | null = null

  constructor(private readonly onText: (text: string) => void) {}

  /** new text arrived from the model */
  push(text: string): void {
    if (!text) return
    this.target += text
    this.start()
  }

  /** the stream ended - drain the rest at full speed, resolve when printed */
  finish(): Promise<void> {
    this.finished = true
    this.start()
    if (this.shown >= this.target.length) return Promise.resolve()
    if (!this.drainResolve) {
      return new Promise<void>((resolve) => {
        this.drainResolve = resolve
      })
    }
    // already waiting on a drain promise from an earlier finish() - keep it
    return Promise.resolve()
  }

  /** show everything at once (stop button, unmount) */
  flush(): void {
    this.shown = this.target.length
    this.onText(this.target)
    this.settle()
  }

  /** stop the loop for good */
  dispose(): void {
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf)
      this.raf = null
    }
    this.settle()
  }

  private settle(): void {
    if (this.drainResolve) {
      const resolve = this.drainResolve
      this.drainResolve = null
      resolve()
    }
  }

  private start(): void {
    if (this.raf !== null) return
    this.lastT = performance.now()
    this.raf = requestAnimationFrame(this.step)
  }

  private readonly step = (t: number): void => {
    this.raf = null
    const dt = Math.max(0, t - this.lastT) / 1000
    this.lastT = t
    const backlog = this.target.length - this.shown

    if (backlog <= 0) {
      if (this.finished) {
        this.settle()
        return
      }
      // nothing new yet - keep the loop warm, she is still writing
      this.raf = requestAnimationFrame(this.step)
      return
    }

    // a calm base pace that speeds up with backlog, and a fast drain once
    // the stream has ended - the way ChatGPT finishes its sentence
    const rate = this.finished
      ? Math.min(1400, 260 + backlog * 3)
      : Math.min(650, 70 + backlog * 1.6)
    const advance = Math.max(1, Math.round(rate * dt))
    this.shown = Math.min(this.shown + advance, this.target.length)
    this.onText(this.target.slice(0, this.shown))

    if (this.shown >= this.target.length && this.finished) {
      this.settle()
      return
    }
    this.raf = requestAnimationFrame(this.step)
  }
}
