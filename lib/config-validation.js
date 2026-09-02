/**
 * Configuration Validation Module
 *
 * Pure validation logic - no side effects, no process.exit
 * Validation errors are thrown and must be caught by the caller.
 */

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/**
 * Validate JWT_SECRET from environment
 * @returns {string} the validated secret
 * @throws {ValidationError} if secret is invalid
 */
function validateJWTSecret() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new ValidationError('JWT_SECRET is required');
  }

  if (secret.trim() === '') {
    throw new ValidationError('JWT_SECRET cannot be empty');
  }

  if (secret === 'change_me_in_production') {
    throw new ValidationError('JWT_SECRET is a placeholder - must be changed from default');
  }

  if (secret.length < 32) {
    throw new ValidationError(`JWT_SECRET must be at least 32 bytes (current: ${secret.length} bytes)`);
  }

  return secret;
}

/**
 * Validate all startup configuration
 * @returns {Object} validated configuration
 * @throws {ValidationError} if any configuration is invalid
 */
function validateStartupConfig() {
  return {
    jwtSecret: validateJWTSecret(),
    port: parseInt(process.env.PORT || '3000', 10),
    startupTimeout: parseInt(process.env.STARTUP_TIMEOUT || '10000', 10),
    nodeEnv: process.env.NODE_ENV || 'production'
  };
}

module.exports = {
  ValidationError,
  validateJWTSecret,
  validateStartupConfig
};
