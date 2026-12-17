import 'dotenv/config';
import { retrieveChunks } from '../src/services/retrieval.service.js';
import { generateAnswer } from '../src/services/llm.service.js';
import { client } from '../src/config/database.js';

const EVAL_CASES = [
  {
    name: 'Factual biography — helicopter to Cincinnati',
    fileName: 'atomic-habits.txt',
    question:
      'Why was James Clear flown in a helicopter to Cincinnati, and what did his father explain to his sister?',
    expectedKeywords: ['cincinnati', 'unequipped', 'eighth-grade graduation'],
    shouldRefuse: false,
  },
  {
    name: 'Conceptual core — identity-based habits',
    fileName: 'atomic-habits.txt',
    question: 'How does identity change relate to building lasting habits?',
    expectedKeywords: ['identity', 'vote', 'person you wish to become'],
    shouldRefuse: false,
  },
  {
    name: 'Specific principle — Plateau of Latent Potential',
    fileName: 'atomic-habits.txt',
    question: 'What is the Valley of Disappointment and the Plateau of Latent Potential?',
    expectedKeywords: ['valley of disappointment', 'delayed', 'ice cube'],
    shouldRefuse: false,
  },
  {
    name: 'Specific mechanism — Habit Stacking formula',
    fileName: 'atomic-habits.txt',
    question: 'What is the exact habit stacking formula?',
    expectedKeywords: ['after', 'current habit', 'new habit'],
    shouldRefuse: false,
  },
  {
    name: 'Multi-turn follow-up pronoun resolution',
    fileName: 'atomic-habits.txt',
    history: [
      { role: 'user', content: 'What is the Two-Minute Rule?' },
      {
        role: 'assistant',
        content:
          'The Two-Minute Rule states that when you start a new habit, it should take less than two minutes to do.',
      },
    ],
    question: 'Give me two examples the author gives for scaling down habits using it.',
    expectedKeywords: ['two minutes', 'read', 'run'],
    shouldRefuse: false,
  },
  {
    name: 'Hallucination guard — out-of-domain question',
    fileName: 'atomic-habits.txt',
    question: 'What does James Clear say about quantum computing algorithms and qubits?',
    expectedKeywords: [],
    shouldRefuse: true,
  },
  {
    name: 'Thoughtful Engineering — Rule of Three',
    fileName: 'sample-book.txt',
    question: 'What is the Rule of Three in system design?',
    expectedKeywords: ['three', 'abstracting', 'premature abstraction'],
    shouldRefuse: false,
  },
];

async function runEval() {
  const books = await client`SELECT id, title, file_name AS "fileName" FROM books`;
  const bookByFile = new Map(books.map((b) => [b.fileName, b]));

  let passed = 0;
  let totalLatency = 0;

  console.log('\n🔬 Running AuthorGPT RAG Evaluation Suite...\n');

  for (const tc of EVAL_CASES) {
    const book = bookByFile.get(tc.fileName);
    if (!book) {
      console.log(`⚠️  SKIP [${tc.name}] — book ${tc.fileName} not indexed`);
      continue;
    }

    const { chunks, meta } = await retrieveChunks({
      question: tc.question,
      bookId: book.id,
      history: tc.history || [],
      topK: 5,
    });

    totalLatency += meta.latencyMs || 0;

    if (tc.shouldRefuse) {
      const ok = chunks.length === 0;
      if (ok) passed++;
      console.log(
        `${ok ? '✅ PASS' : '❌ FAIL'} [${tc.name}] | chunks=${chunks.length} | ${meta.latencyMs}ms`
      );
      continue;
    }

    const { answer } = await generateAnswer({
      question: tc.question,
      chunks,
      history: tc.history || [],
    });

    const combinedContext = chunks.map((c) => c.content.toLowerCase()).join('\n');
    const hitCount = tc.expectedKeywords.filter((kw) => combinedContext.includes(kw)).length;
    const recallOk = chunks.length > 0 && hitCount >= Math.min(2, tc.expectedKeywords.length);
    const hasCitation = /\[Excerpt\s+\d+/i.test(answer);
    const ok = recallOk && hasCitation;
    if (ok) passed++;

    console.log(
      `${ok ? '✅ PASS' : '❌ FAIL'} [${tc.name}] | hits=${hitCount}/${tc.expectedKeywords.length} | chunks=${chunks.length} | topRerank=${chunks[0]?.rerankScore ?? 'n/a'} | cite=${hasCitation} | ${meta.latencyMs}ms`
    );
  }

  console.log(`\n📊 Score: ${passed}/${EVAL_CASES.length} passed | Avg retrieval latency: ${Math.round(totalLatency / EVAL_CASES.length)}ms\n`);
  await client.end();
  process.exit(passed === EVAL_CASES.length ? 0 : 1);
}

runEval().catch(async (err) => {
  console.error(err);
  await client.end();
  process.exit(1);
});
