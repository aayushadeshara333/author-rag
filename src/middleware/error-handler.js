import { logger } from '../utils/logger.js';

/**
 * Global error handler middleware.
 * Catches all unhandled errors and returns a consistent, actionable JSON response.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';

  // Normalize upstream Mistral API billing/auth/rate-limit errors cleanly
  if (/Status 402|billing_no_api_budget_configured/i.test(message)) {
    statusCode = 402;
    message =
      'Mistral AI API returned 402 (no active API budget configured). Please add billing/credits to your Mistral API account and retry.';
  } else if (/Status 401|Unauthorized/i.test(message)) {
    statusCode = 401;
    message = 'Mistral AI API authentication failed. Check MISTRAL_API_KEY in .env.';
  }

  logger.error(
    {
      err,
      method: req.method,
      url: req.originalUrl,
      statusCode,
    },
    'Request error'
  );

  res.status(statusCode).json({
    success: false,
    error: {
      message,
      ...(err.existingBook && { existingBook: err.existingBook }),
      ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
    },
  });
}

/**
 * 404 handler for unmatched routes.
 */
export function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    error: {
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    },
  });
}
