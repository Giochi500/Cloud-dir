/**
 * Startup Orchestration Module
 *
 * Coordinates the startup sequence in the correct order:
 * 1. Validate configuration
 * 2. Initialize database
 * 3. Start listening (with timeout)
 *
 * Used by production (server.js) and tests.
 * All dependencies are injected for testability.
 */

/**
 * Execute startup sequence with proper error handling and ordering
 *
 * @param {Object} options - Startup dependencies
 * @param {Function} options.validateConfig - Configuration validator (throws ValidationError)
 * @param {Object} options.app - Express app instance
 * @param {Function} options.initDatabase - Database initialization (async, can throw)
 * @param {Function} options.createListener - Listener adapter factory (returns Promise<server>)
 * @returns {Promise<Object>} the HTTP server instance
 * @throws {Error} if any startup step fails
 */
async function startupSequence(options) {
  const {
    validateConfig,
    app,
    initDatabase,
    createListener,
    onError
  } = options;

  try {
    // Step 1: Validate configuration
    const config = validateConfig();
    // eslint-disable-next-line no-console
    console.log('✓ Configuration validated');

    // Step 2: Initialize database
    await initDatabase();
    // eslint-disable-next-line no-console
    console.log('✓ Database initialized');

    // Step 3: Start listening
    const server = await createListener(app, config.port, config.startupTimeout);

    // Log actual assigned address (important for port 0 / dynamic assignment)
    const addr = server.address();
    const host = addr.address === '::' ? 'localhost' : addr.address;
    // eslint-disable-next-line no-console
    console.log(`Server running at http://${host}:${addr.port}`);

    return server;
  } catch (err) {
    if (onError) {
      onError(err);
    }
    throw err;
  }
}

module.exports = { startupSequence };
