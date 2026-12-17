/**
 * Creates an Express middleware that validates the request body against a Zod schema.
 *
 * @param {import('zod').ZodSchema} schema — Zod schema for validation
 * @returns {import('express').RequestHandler}
 */
export function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      const errors = result.error.flatten().fieldErrors;

      return res.status(400).json({
        success: false,
        error: {
          message: 'Validation failed',
          details: errors,
        },
      });
    }

    // Replace body with parsed (and potentially transformed) data
    req.body = result.data;
    next();
  };
}
