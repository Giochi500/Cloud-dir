/**
 * HTTP Listener Adapter
 *
 * Wraps app.listen() with a Promise-based contract that:
 * - Resolves only when server is actually listening (verified via 'listening' event)
 * - Rejects on binding/startup errors
 * - Attaches and removes temporary startup listeners
 * - Never relies on callback execution timing or arbitrary event-loop delays
 * - Returns the actual http.Server for graceful shutdown
 *
 * Follows the production contract exactly, enabling tests to inject realistic fakes.
 */

/**
 * Wrap app.listen() with Promise-based listener contract
 *
 * @param {Object} app - Express app instance
 * @param {number} port - Port to listen on
 * @param {number} timeout - Milliseconds before rejecting if listening never occurs (default: 10000)
 * @returns {Promise<Object>} Resolves with http.Server when listening; rejects on error
 * @throws {Error} Synchronous exceptions from app.listen()
 */
async function createListenerAdapter(app, port, timeout = 10000) {
  let server;
  let timeoutHandle;
  let resolved = false;

  try {
    // Step 1: Call app.listen() and capture the returned http.Server immediately
    // This call may throw synchronously (e.g., invalid port), which we don't catch here
    server = app.listen(port);

    // Step 2: Set up timeout to reject if listening never succeeds
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new Error(`Invalid startup timeout: ${timeout}ms`);
    }

    // Step 3: Wrap in a Promise with event-based settlement
    return await new Promise((resolve, reject) => {
      // Handler for successful listening - fires once when socket is bound
      const onListening = () => {
        if (resolved) return;
        resolved = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        // Detach listeners
        server.removeListener('listening', onListening);
        server.removeListener('error', onError);
        resolve(server);
      };

      // Handler for binding/startup errors
      const onError = (err) => {
        if (resolved) return;
        resolved = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        // Detach listeners
        server.removeListener('listening', onListening);
        server.removeListener('error', onError);
        reject(err);
      };

      // Handler for timeout
      const onTimeout = () => {
        if (resolved) return;
        resolved = true;
        // Detach listeners
        server.removeListener('listening', onListening);
        server.removeListener('error', onError);
        // Close the half-open server
        server.close();
        const timeoutErr = new Error(`Startup timeout after ${timeout}ms - server never reached listening state`);
        timeoutErr.code = 'STARTUP_TIMEOUT';
        reject(timeoutErr);
      };

      // Attach startup listeners BEFORE checking if already listening
      // (in case server was already listening, event won't fire)
      server.on('listening', onListening);
      server.on('error', onError);
      timeoutHandle = setTimeout(onTimeout, timeout);

      // Check if server is already listening
      // This can happen if app.listen() calls the callback synchronously
      // (though real Node.js HTTP does not, some Express middleware might)
      if (server.listening) {
        onListening();
      }
    });
  } catch (err) {
    // Synchronous exception from app.listen() - close the server if it was created
    if (server && typeof server.close === 'function') {
      server.close();
    }
    throw err;
  }
}

module.exports = { createListenerAdapter };
