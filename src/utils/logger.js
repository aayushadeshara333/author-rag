import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Structured JSON logger.
 * Pretty-prints in development, outputs raw JSON in production for log aggregation.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  ...(isProduction
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:HH:MM:ss.l',
            ignore: 'pid,hostname',
          },
        },
      }),
});
