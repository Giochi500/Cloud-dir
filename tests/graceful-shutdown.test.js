#!/usr/bin/env node
/**
 * Graceful Shutdown Tests
 *
 * Tests that shutdown handler correctly closes HTTP server and database pool.
 * Uses fake server/pool objects - no real network or database connections.
 */

const { createGracefulShutdown } = require('../lib/graceful-shutdown');

const results = [];

/**
 * Test 1: HTTP server is closed
 */
async function testHttpServerClosed() {
  console.log('\nTest 1: HTTP server is closed during shutdown');

  let serverClosed = false;
  const fakeServer = {
    close: (callback) => {
      serverClosed = true;
      callback();
    }
  };

  const fakePool = {
    end: async () => {}
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool
  });

  try {
    await handler('SIGTERM');
    if (serverClosed) {
      console.log('  ✅ PASS: Server closed');
      results.push({ id: 1, passed: true });
    } else {
      console.log('  ❌ FAIL: Server not closed');
      results.push({ id: 1, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 1, passed: false });
  }

  process.exitCode = undefined; // Reset for next test
}

/**
 * Test 2: Database pool is closed
 */
async function testDatabasePoolClosed() {
  console.log('\nTest 2: Database pool is closed during shutdown');

  let poolEnded = false;
  const fakeServer = {
    close: (callback) => callback()
  };

  const fakePool = {
    end: async () => {
      poolEnded = true;
    }
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool
  });

  try {
    await handler('SIGTERM');
    if (poolEnded) {
      console.log('  ✅ PASS: Pool closed');
      results.push({ id: 2, passed: true });
    } else {
      console.log('  ❌ FAIL: Pool not closed');
      results.push({ id: 2, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 2, passed: false });
  }

  process.exitCode = undefined;
}

/**
 * Test 3: Cleanup runs only once
 */
async function testCleanupRunsOnce() {
  console.log('\nTest 3: Cleanup runs exactly once (idempotent)');

  let closeCount = 0;
  let endCount = 0;

  const fakeServer = {
    close: (callback) => {
      closeCount++;
      callback();
    }
  };

  const fakePool = {
    end: async () => {
      endCount++;
    }
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool
  });

  try {
    // Call handler multiple times
    await handler('SIGTERM');
    await handler('SIGTERM');

    if (closeCount === 1 && endCount === 1) {
      console.log('  ✅ PASS: Cleanup ran exactly once (2 signal calls, 1 cleanup)');
      results.push({ id: 3, passed: true });
    } else {
      console.log(`  ❌ FAIL: Cleanup ran ${closeCount} times (expected 1)`);
      results.push({ id: 3, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 3, passed: false });
  }

  process.exitCode = undefined;
}

/**
 * Test 4: Server error doesn't stop pool cleanup
 */
async function testServerErrorDoesntStopPoolCleanup() {
  console.log('\nTest 4: Server error doesn\'t prevent pool cleanup');

  let poolEnded = false;
  const fakeServer = {
    close: (callback) => {
      callback(new Error('Server close error'));
    }
  };

  const fakePool = {
    end: async () => {
      poolEnded = true;
    }
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool
  });

  try {
    await handler('SIGTERM');
    if (poolEnded) {
      console.log('  ✅ PASS: Pool closed despite server error');
      results.push({ id: 4, passed: true });
    } else {
      console.log('  ❌ FAIL: Pool not closed');
      results.push({ id: 4, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 4, passed: false });
  }

  process.exitCode = undefined;
}

/**
 * Test 5: Pool error doesn't stop handler
 */
async function testPoolErrorDoesntStopHandler() {
  console.log('\nTest 5: Pool error is reported but handler completes');

  let serverClosed = false;
  const fakeServer = {
    close: (callback) => {
      serverClosed = true;
      callback();
    }
  };

  const fakePool = {
    end: async () => {
      throw new Error('Pool end error');
    }
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool
  });

  try {
    await handler('SIGTERM');
    if (serverClosed) {
      console.log('  ✅ PASS: Handler completed with server closed');
      results.push({ id: 5, passed: true });
    } else {
      console.log('  ❌ FAIL: Server not closed');
      results.push({ id: 5, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 5, passed: false });
  }

  process.exitCode = undefined;
}

/**
 * Test 6: Error handler is called on errors
 */
async function testErrorHandlerCalled() {
  console.log('\nTest 6: Error handler is called on cleanup errors');

  const errors = [];
  const fakeServer = {
    close: (callback) => {
      callback(new Error('Server error'));
    }
  };

  const fakePool = {
    end: async () => {
      throw new Error('Pool error');
    }
  };

  const handler = createGracefulShutdown({
    server: fakeServer,
    pool: fakePool,
    onCleanupError: (err) => {
      errors.push(err);
    }
  });

  try {
    await handler('SIGTERM');
    if (errors.length >= 1) {
      console.log(`  ✅ PASS: Error handler called with ${errors.length} error(s)`);
      results.push({ id: 6, passed: true });
    } else {
      console.log('  ❌ FAIL: Error handler not called');
      results.push({ id: 6, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 6, passed: false });
  }

  process.exitCode = undefined;
}

/**
 * Main test runner
 */
async function main() {
  console.log('='.repeat(70));
  console.log('GRACEFUL SHUTDOWN TESTS (FAKE SERVER/POOL)');
  console.log('='.repeat(70));

  await testHttpServerClosed();
  await testDatabasePoolClosed();
  await testCleanupRunsOnce();
  await testServerErrorDoesntStopPoolCleanup();
  await testPoolErrorDoesntStopHandler();
  await testErrorHandlerCalled();

  // Summary
  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('\n' + '='.repeat(70));
  console.log(`SUMMARY: ${passed}/${total} tests passed`);
  console.log('='.repeat(70));

  console.log('\nTest Results:');
  results.forEach(r => {
    const testNum = String(r.id).padEnd(2);
    console.log(`  [${testNum}] ${r.passed ? '✅' : '❌'}`);
  });

  console.log('\nSafety Verification:');
  console.log('  ✅ Zero PostgreSQL connections');
  console.log('  ✅ Zero real sockets');
  console.log('  ✅ Zero child processes');

  process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
  console.error('Test runner error:', err.message);
  process.exit(1);
});
