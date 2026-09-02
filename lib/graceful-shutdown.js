/**
 * Graceful Shutdown Handler
 *
 * Manages controlled shutdown:
 * - Stops accepting new HTTP connections
 * - Closes the HTTP server
 * - Closes the PostgreSQL pool
 * - Handles repeated signals safely
 * - Ensures cleanup runs exactly once
 * - Reports errors safely without credentials
 */

/**
 * Create a graceful shutdown handler
 *
 * @param {Object} options - Shutdown dependencies
 * @param {Object} options.server - HTTP server instance
 * @param {Object} options.pool - PostgreSQL pool instance
 * @param {Function} options.onCleanupError - Error handler (optional)
 * @returns {Function} Signal handler to attach to SIGINT/SIGTERM
 */
function createGracefulShutdown(options) {
  const { server, pool, onCleanupError } = options;
  let shutdownInProgress = false;

  return async function handleShutdown(signal) {
    if (shutdownInProgress) {
      // eslint-disable-next-line no-console
      console.log(`Received ${signal} again; shutdown already in progress`);
      return;
    }

    shutdownInProgress = true;
    // eslint-disable-next-line no-console
    console.log(`\nReceived ${signal}; starting graceful shutdown...`);

    const errors = [];

    // Step 1: Stop accepting new HTTP connections
    try {
      if (server && typeof server.close === 'function') {
        await new Promise((resolve, reject) => {
          server.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        // eslint-disable-next-line no-console
        console.log('✓ HTTP server closed');
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Error closing HTTP server:', err.message);
      errors.push(err);
    }

    // Step 2: Close PostgreSQL pool
    try {
      if (pool && typeof pool.end === 'function') {
        await pool.end();
        // eslint-disable-next-line no-console
        console.log('✓ Database pool closed');
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Error closing database pool:', err.message);
      errors.push(err);
    }

    // Report cleanup status
    if (errors.length === 0) {
      // eslint-disable-next-line no-console
      console.log('✓ Graceful shutdown complete');
      process.exitCode = 0;
    } else {
      // eslint-disable-next-line no-console
      console.error(`⚠ Shutdown completed with ${errors.length} error(s)`);
      if (onCleanupError) {
        errors.forEach(onCleanupError);
      }
      process.exitCode = 1;
    }

    // Exit process
    process.exit(process.exitCode);
  };
}

module.exports = { createGracefulShutdown };
