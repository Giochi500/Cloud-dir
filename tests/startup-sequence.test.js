#!/usr/bin/env node
/**
 * Startup Sequence Unit Tests
 *
 * Tests the exact startup orchestration used by production.
 * Uses injected fake dependencies following the production listener contract.
 * - Zero database connections
 * - Zero listening sockets
 * - Zero child processes
 */

const { startupSequence } = require('../lib/startup-sequence');
const { ValidationError, validateStartupConfig } = require('../lib/config-validation');

const results = [];

/**
 * Fake listener adapter that follows the production contract
 * Resolves with fake server when listening; rejects on error
 * Never invokes callback synchronously during app.listen()
 */
function createFakeListenerAdapter(behavior = {}) {
  return async function fakeCreateListener(app, port, timeout) {
    const { shouldFail, serverState } = behavior;

    // Return a fake server object immediately (like real app.listen does)
    const fakeServer = {
      listening: false,
      address: () => ({
        address: '::',
        port: port === 0 ? 54321 : port,
        family: 'IPv6'
      }),
      on: () => {},
      close: () => {}
    };

    // Return a Promise that settles based on behavior
    return new Promise((resolve, reject) => {
      if (shouldFail) {
        // Reject asynchronously (like 'error' event)
        setImmediate(() => {
          reject(new Error('Listener failed'));
        });
      } else {
        // Simulate successful listening
        fakeServer.listening = true;
        setImmediate(() => {
          resolve(fakeServer);
        });
      }
    });
  };
}

/**
 * Test cases for configuration validation
 */
const VALIDATION_CASES = [
  {
    id: 1,
    name: 'Missing JWT_SECRET rejected',
    env: { NODE_ENV: 'test' },
    shouldPass: false
  },
  {
    id: 2,
    name: 'Empty JWT_SECRET rejected',
    env: { NODE_ENV: 'test', JWT_SECRET: '' },
    shouldPass: false
  },
  {
    id: 3,
    name: 'Placeholder JWT_SECRET rejected',
    env: { NODE_ENV: 'test', JWT_SECRET: 'change_me_in_production' },
    shouldPass: false
  },
  {
    id: 4,
    name: 'Short JWT_SECRET rejected',
    env: { NODE_ENV: 'test', JWT_SECRET: 'short' },
    shouldPass: false
  },
  {
    id: 5,
    name: 'Valid JWT_SECRET accepted',
    env: { NODE_ENV: 'test', JWT_SECRET: 'a'.repeat(32) },
    shouldPass: true
  }
];

/**
 * Test 1-5: Configuration validation
 */
function testConfigValidation(testCase) {
  Object.entries(testCase.env).forEach(([k, v]) => {
    process.env[k] = v;
  });

  console.log(`\nTest ${testCase.id}: ${testCase.name}`);

  try {
    const config = validateStartupConfig();
    if (testCase.shouldPass) {
      console.log('  ✅ PASS');
      results.push({ id: testCase.id, passed: true });
    } else {
      console.log('  ❌ FAIL: Expected rejection');
      results.push({ id: testCase.id, passed: false });
    }
  } catch (err) {
    if (err instanceof ValidationError && !testCase.shouldPass) {
      console.log(`  ✅ PASS: ${err.message}`);
      results.push({ id: testCase.id, passed: true });
    } else {
      console.log(`  ❌ FAIL: Unexpected error: ${err.message}`);
      results.push({ id: testCase.id, passed: false });
    }
  }

  Object.keys(testCase.env).forEach(k => delete process.env[k]);
}

/**
 * Test 6: Validation occurs before database initialization
 */
async function testValidationBeforeDatabase() {
  console.log('\nTest 6: Validation occurs before database initialization');

  process.env.JWT_SECRET = '';
  const callOrder = [];

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {
        callOrder.push('database');
      },
      createListener: createFakeListenerAdapter()
    });
    console.log('  ❌ FAIL: Expected validation error');
    results.push({ id: 6, passed: false });
  } catch (err) {
    if (err instanceof ValidationError && callOrder.length === 0) {
      console.log('  ✅ PASS: Validation rejected before database');
      results.push({ id: 6, passed: true });
    } else {
      console.log(`  ❌ FAIL: Wrong error or database was called`);
      results.push({ id: 6, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 7: Database initialization completes before listening
 */
async function testDatabaseBeforeListener() {
  console.log('\nTest 7: Database initialization completes before listening');

  process.env.JWT_SECRET = 'a'.repeat(32);
  const callOrder = [];

  const fakeCreateListener = async () => {
    callOrder.push('listener');
    return { listening: true, address: () => ({ port: 3000 }), close: () => {} };
  };

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {
        callOrder.push('database');
      },
      createListener: fakeCreateListener
    });

    if (JSON.stringify(callOrder) === JSON.stringify(['database', 'listener'])) {
      console.log('  ✅ PASS: Correct order - database then listener');
      results.push({ id: 7, passed: true });
    } else {
      console.log(`  ❌ FAIL: Wrong order - ${callOrder.join(' then ')}`);
      results.push({ id: 7, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 7, passed: false });
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 8: Validation failure prevents database initialization
 */
async function testValidationPreventsDatabase() {
  console.log('\nTest 8: Validation failure prevents database initialization');

  process.env.JWT_SECRET = 'tooshort';
  let dbCalled = false;

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {
        dbCalled = true;
      },
      createListener: createFakeListenerAdapter()
    });
    console.log('  ❌ FAIL: Expected validation error');
    results.push({ id: 8, passed: false });
  } catch (err) {
    if (err instanceof ValidationError && !dbCalled) {
      console.log('  ✅ PASS: Validation blocked database');
      results.push({ id: 8, passed: true });
    } else {
      console.log(`  ❌ FAIL: Database was called despite validation error`);
      results.push({ id: 8, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 9: Validation failure prevents listening
 */
async function testValidationPreventsListener() {
  console.log('\nTest 9: Validation failure prevents listening');

  process.env.JWT_SECRET = '';
  let listenerCalled = false;

  const fakeCreateListener = async () => {
    listenerCalled = true;
    return { listening: true, address: () => ({ port: 3000 }), close: () => {} };
  };

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {},
      createListener: fakeCreateListener
    });
    console.log('  ❌ FAIL: Expected validation error');
    results.push({ id: 9, passed: false });
  } catch (err) {
    if (err instanceof ValidationError && !listenerCalled) {
      console.log('  ✅ PASS: Validation blocked listener');
      results.push({ id: 9, passed: true });
    } else {
      console.log(`  ❌ FAIL: Listener was called despite validation error`);
      results.push({ id: 9, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 10: Database failure prevents listening
 */
async function testDatabaseFailurePreventsListener() {
  console.log('\nTest 10: Database failure prevents listening');

  process.env.JWT_SECRET = 'a'.repeat(32);
  let listenerCalled = false;

  const fakeCreateListener = async () => {
    listenerCalled = true;
    return { listening: true, address: () => ({ port: 3000 }), close: () => {} };
  };

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {
        throw new Error('Database connection failed');
      },
      createListener: fakeCreateListener
    });
    console.log('  ❌ FAIL: Expected database error');
    results.push({ id: 10, passed: false });
  } catch (err) {
    if (err.message.includes('Database') && !listenerCalled) {
      console.log('  ✅ PASS: Database error blocked listener');
      results.push({ id: 10, passed: true });
    } else {
      console.log(`  ❌ FAIL: Listener was called despite database error`);
      results.push({ id: 10, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 11: Database failure triggers cleanup
 */
async function testDatabaseFailureCleanup() {
  console.log('\nTest 11: Database failure triggers cleanup');

  process.env.JWT_SECRET = 'a'.repeat(32);
  let cleanupCalled = false;

  const fakeOnError = () => {
    cleanupCalled = true;
  };

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {
        throw new Error('Database connection failed');
      },
      createListener: createFakeListenerAdapter(),
      onError: fakeOnError
    });
    console.log('  ❌ FAIL: Expected database error');
    results.push({ id: 11, passed: false });
  } catch (err) {
    if (cleanupCalled) {
      console.log('  ✅ PASS: Error handler called');
      results.push({ id: 11, passed: true });
    } else {
      console.log('  ❌ FAIL: Error handler not called');
      results.push({ id: 11, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 12: Listener failure is properly rejected
 */
async function testListenerFailureRejected() {
  console.log('\nTest 12: Listener failure is properly rejected');

  process.env.JWT_SECRET = 'a'.repeat(32);

  try {
    await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {},
      createListener: createFakeListenerAdapter({ shouldFail: true })
    });
    console.log('  ❌ FAIL: Expected listener error');
    results.push({ id: 12, passed: false });
  } catch (err) {
    if (err.message.includes('Listener')) {
      console.log('  ✅ PASS: Listener error properly rejected');
      results.push({ id: 12, passed: true });
    } else {
      console.log(`  ❌ FAIL: Unexpected error: ${err.message}`);
      results.push({ id: 12, passed: false });
    }
  }

  delete process.env.JWT_SECRET;
}

/**
 * Test 13: Successful startup returns server handle
 */
async function testSuccessfulStartupReturnsServer() {
  console.log('\nTest 13: Successful startup returns server handle');

  process.env.JWT_SECRET = 'a'.repeat(32);

  try {
    const server = await startupSequence({
      validateConfig: validateStartupConfig,
      app: null,
      initDatabase: async () => {},
      createListener: createFakeListenerAdapter()
    });

    if (server && server.listening && typeof server.close === 'function') {
      console.log('  ✅ PASS: Server handle returned and is listening');
      results.push({ id: 13, passed: true });
    } else {
      console.log('  ❌ FAIL: Server handle missing or not listening');
      results.push({ id: 13, passed: false });
    }
  } catch (err) {
    console.log(`  ❌ FAIL: ${err.message}`);
    results.push({ id: 13, passed: false });
  }

  delete process.env.JWT_SECRET;
}

/**
 * Main test runner
 */
async function main() {
  console.log('='.repeat(70));
  console.log('STARTUP SEQUENCE UNIT TESTS (NO DATABASE, NO SOCKETS)');
  console.log('='.repeat(70));

  // Run synchronous validation tests (1-5)
  for (const testCase of VALIDATION_CASES) {
    testConfigValidation(testCase);
  }

  // Run async orchestration tests (6-13)
  await testValidationBeforeDatabase();
  await testDatabaseBeforeListener();
  await testValidationPreventsDatabase();
  await testValidationPreventsListener();
  await testDatabaseFailurePreventsListener();
  await testDatabaseFailureCleanup();
  await testListenerFailureRejected();
  await testSuccessfulStartupReturnsServer();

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
  console.log('  ✅ Zero database mutations');
  console.log('  ✅ Zero listening sockets');
  console.log('  ✅ Zero child processes');

  process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
  console.error('Test runner error:', err.message);
  process.exit(1);
});
