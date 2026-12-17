import { readFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { logger } from './logger.js';

/**
 * Reads a text file from disk and returns its UTF-8 content, buffer, and filename.
 */
export async function readTextFile(filePath) {
  const absolutePath = resolve(filePath);
  logger.info({ path: absolutePath }, 'Reading text file');

  try {
    const buffer = await readFile(absolutePath);
    const content = buffer.toString('utf-8');

    if (!content.trim()) {
      throw new Error(`File is empty: ${absolutePath}`);
    }

    const fileName = basename(absolutePath);
    logger.info({ fileName, characters: content.length }, 'File read successfully');

    return { content, fileName, buffer };
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`File not found: ${absolutePath}`);
    }
    throw error;
  }
}

/**
 * Reads a binary file (e.g., PDF) from disk and returns its buffer and filename.
 */
export async function readBinaryFile(filePath) {
  const absolutePath = resolve(filePath);
  logger.info({ path: absolutePath }, 'Reading binary file');

  try {
    const buffer = await readFile(absolutePath);
    if (!buffer.length) {
      throw new Error(`File is empty: ${absolutePath}`);
    }

    const fileName = basename(absolutePath);
    return { buffer, fileName };
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`File not found: ${absolutePath}`);
    }
    throw error;
  }
}
