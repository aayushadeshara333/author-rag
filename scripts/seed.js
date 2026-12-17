import 'dotenv/config';
import { ensureSchemaReady } from '../src/db/migrate.js';
import { ingestDocument } from '../src/services/ingestion.service.js';
import { logger } from '../src/utils/logger.js';

/**
 * CLI seed / re-index script.
 *
 * Usage:
 *   npm run seed -- --file ./data/atomic-habits.txt --title "Atomic Habits" --author "James Clear" --replace
 */
function parseArgs() {
  const args = process.argv.slice(2);
  const parsed = {
    file: './data/atomic-habits.txt',
    title: 'Atomic Habits',
    author: 'James Clear',
    replace: false,
  };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file' && args[i + 1]) {
      parsed.file = args[++i];
    } else if (args[i] === '--title' && args[i + 1]) {
      parsed.title = args[++i];
    } else if (args[i] === '--author' && args[i + 1]) {
      parsed.author = args[++i];
    } else if (args[i] === '--replace') {
      parsed.replace = true;
    }
  }

  return parsed;
}

async function seed() {
  const { file, title, author, replace } = parseArgs();

  logger.info({ file, title, author, replace }, '🌱 Starting seed ingestion');

  try {
    await ensureSchemaReady();

    const result = await ingestDocument({
      filePath: file,
      title,
      author,
      replaceExisting: replace,
    });

    logger.info(result, '🎉 Seed ingestion complete!');
    console.log('\n📊 Ingestion Summary:');
    console.log(`   Book ID:         ${result.bookId}`);
    console.log(`   Title:           ${result.title}`);
    console.log(`   Author:          ${result.author}`);
    console.log(`   Embedding Model: ${result.embeddingModel}`);
    console.log(`   Chunks Created:  ${result.chunksCreated}`);
    console.log(`   Chapters Found:  ${result.detectedChaptersCount}`);
    console.log(`   Time Taken:      ${result.elapsedSeconds}s\n`);
  } catch (error) {
    logger.error({ err: error }, '❌ Seed ingestion failed');
    console.error(`\nError: ${error.message}\n`);
    process.exitCode = 1;
  }

  const { client } = await import('../src/config/database.js');
  await client.end();
}

seed();
