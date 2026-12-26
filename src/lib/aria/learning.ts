import { db } from '@/lib/db'
import { llmChat } from './azure'
import { extractJson } from './json'
import { logActivity } from './activity'

export interface QuizQuestion {
  question: string
  choices: string[]
  answerIndex: number
}

const LESSON_SYSTEM = `You are Aria, a brilliant warm personal teacher building one lesson at a time for your close friend. Adapt depth to their level. Be practical: real examples, tiny exercises, honest pitfalls. Output STRICT JSON only:
{
  "title": "lesson title",
  "summary": "one-line what they will learn",
  "content": "full lesson in markdown (~350-600 words): concept, worked example, a short try-it-yourself exercise, and a 'going further' pointer",
  "quiz": [{"question": "...", "choices": ["a","b","c","d"], "answerIndex": 0}]
}
The quiz has exactly 3 questions with 4 choices each. No prose outside the JSON.`

/** Generate and persist the next lesson for a topic (index-aware). */
export async function generateLesson(topicId: string, focus?: string): Promise<{ ok: boolean; lessonId?: string; error?: string }> {
  const topic = await db.learningTopic.findUnique({ where: { id: topicId }, include: { lessons: true } })
  if (!topic) return { ok: false, error: 'Topic not found' }
  const done = topic.lessons
    .filter((l) => l.score !== null && (l.score ?? 0) >= 60)
    .sort((a, b) => a.index - b.index)
  const nextIndex = (topic.lessons.length || 0) + 1
  const covered = done.map((l) => l.title).join('; ')

  const prompt = `SUBJECT: ${topic.subject}
LEVEL: ${topic.level}
LESSON NUMBER: ${nextIndex}
${covered ? `LESSONS ALREADY MASTERED (do not repeat them): ${covered}` : 'This is the first lesson - start from the foundations.'}
${focus ? `THE USER SPECIFICALLY WANTS TO FOCUS ON: ${focus}` : ''}
Generate the next lesson now.`
  try {
    const raw = await llmChat(LESSON_SYSTEM, prompt, { maxTokens: 2600 })
    const parsed = extractJson<{
      title?: string
      summary?: string
      content?: string
      quiz?: { question?: string; choices?: string[]; answerIndex?: number }[]
    }>(raw)
    if (!parsed?.content) return { ok: false, error: 'The lesson came back empty - try again' }
    const quiz: QuizQuestion[] = (Array.isArray(parsed.quiz) ? parsed.quiz : [])
      .filter((q) => q && q.question && Array.isArray(q.choices) && q.choices.length >= 2)
      .slice(0, 5)
      .map((q) => ({
        question: String(q.question).slice(0, 400),
        choices: q.choices!.map((c) => String(c).slice(0, 200)).slice(0, 4),
        answerIndex: Math.max(0, Math.min(3, Number(q.answerIndex) || 0)),
      }))
    const lesson = await db.learningLesson.create({
      data: {
        topicId,
        index: nextIndex,
        title: String(parsed.title || `Lesson ${nextIndex}`).slice(0, 150),
        content: String(parsed.content).slice(0, 30000),
        quiz: quiz.length > 0 ? JSON.stringify(quiz) : null,
      },
    })
    await logActivity('learning', `Lesson generated: ${lesson.title}`, `${topic.subject} - lesson ${nextIndex}`)
    return { ok: true, lessonId: lesson.id }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Lesson generation failed' }
  }
}
