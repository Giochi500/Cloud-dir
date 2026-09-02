const express = require('express');
const XLSX = require('xlsx');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const { startupSequence } = require('./lib/startup-sequence');
const { validateStartupConfig } = require('./lib/config-validation');
const { createListenerAdapter } = require('./lib/listener-adapter');
const { createGracefulShutdown } = require('./lib/graceful-shutdown');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Rate limiting
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 attempts
  message: 'Too many login attempts, please try again later',
  standardHeaders: true,
  legacyHeaders: false,
});

const adminCreateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 attempts
  message: 'Too many user creation attempts',
  standardHeaders: true,
  legacyHeaders: false,
});

const SALARY_DIR = process.env.SALARY_DIR || 'D:\\Cloude-dir\\data';

// PostgreSQL connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Initialize database
async function initDatabase() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        role VARCHAR(50) NOT NULL CHECK (role IN ('admin', 'manager', 'hr')),
        department VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('Database initialized');
  } catch (err) {
    console.error('Error initializing database:', err);
  }
}

// JWT middleware
function verifyToken(req, res, next) {
  const token = req.headers['authorization']?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });

  jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
    if (err) return res.status(401).json({ error: 'Invalid token' });
    req.user = decoded;
    next();
  });
}

// Role check middleware
function checkRole(roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    next();
  };
}

// Helper: Get all salary files by month
function getSalaryFiles() {
  const files = {};
  try {
    const months = fs.readdirSync(SALARY_DIR);
    months.forEach(month => {
      const monthPath = path.join(SALARY_DIR, month);
      if (fs.statSync(monthPath).isDirectory()) {
        const monthFiles = fs.readdirSync(monthPath);
        monthFiles.forEach(file => {
          if (file.includes('სტანდარტიზებული') && file.endsWith('.xlsx')) {
            files[month] = path.join(monthPath, file);
          }
        });
      }
    });
  } catch (err) {
    console.error('Error reading salary directory:', err);
  }
  return files;
}

// Helper: Read Excel file
function readExcelFile(filePath) {
  try {
    const workbook = XLSX.readFile(filePath);
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json(worksheet);

    // Filter out rows with no employee name (header/empty rows)
    const filtered = data.filter(row => {
      const name = row['__EMPTY_4'];
      const isHeader = name === 'სახელი და გვარი' || name === 'Name' || !name;
      const isComment = String(name).includes('ერთიანი') || String(name).includes('ავტომატური');
      return name && !isHeader && !isComment && name !== 'N/A' && String(name).trim() !== '';
    });

    return filtered;
  } catch (err) {
    console.error('Error reading Excel:', err);
    return [];
  }
}

// Helper: Write Excel file
function writeExcelFile(filePath, data, headers) {
  try {
    const workbook = XLSX.readFile(filePath);
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];

    // Update rows
    const ws_data = [headers, ...data];
    const new_worksheet = XLSX.utils.aoa_to_sheet(ws_data);

    workbook.Sheets[workbook.SheetNames[0]] = new_worksheet;
    XLSX.writeFile(workbook, filePath);
    return true;
  } catch (err) {
    console.error('Error writing Excel:', err);
    return false;
  }
}

// POST: Create user (admin only - protected endpoint)
app.post('/api/users', verifyToken, checkRole(['admin']), adminCreateLimiter, async (req, res) => {
  try {
    const { username, email, password, role, department } = req.body;

    // Validation
    if (!username || !email || !password || !role) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Validate username format
    if (!/^[a-zA-Z0-9_.-]{3,}$/.test(username)) {
      return res.status(400).json({ error: 'Invalid username format' });
    }

    // Validate email format
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    // Validate password strength (12+ characters)
    if (typeof password !== 'string' || password.length < 12) {
      return res.status(400).json({ error: 'Password must be at least 12 characters' });
    }

    // Strict role validation
    const allowedRoles = ['admin', 'manager', 'hr'];
    if (!allowedRoles.includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const result = await pool.query(
      'INSERT INTO users (username, email, password, role, department) VALUES ($1, $2, $3, $4, $5) RETURNING id, username, email, role, created_at',
      [username, email, hashedPassword, role, department || null]
    );

    // Log user creation (NOT password or hash)
    console.log(`[AUDIT] User created: ${result.rows[0].username} (${role}) by admin ${req.user.username}`);

    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Unable to create account' });
    }
    console.error('Error creating user:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST: Login (with rate limiting)
app.post('/api/login', loginLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password);

    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, department: user.department },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({ success: true, token, user: { id: user.id, username: user.username, role: user.role } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET: Current user (requires authentication)
app.get('/api/user', verifyToken, (req, res) => {
  res.json({ user: req.user });
});

// GET: List all employees (requires authentication)
app.get('/api/employees', verifyToken, (req, res) => {
  try {
    const files = getSalaryFiles();
    const monthKey = Object.keys(files)[0];

    if (!monthKey) {
      return res.status(404).json({ error: 'No salary files found' });
    }

    const employees = readExcelFile(files[monthKey]);

    // Log first employee to debug column names
    if (employees.length > 0) {
      console.log('First employee keys:', Object.keys(employees[0]));
      console.log('First employee:', employees[0]);
    }

    const employeeList = employees.map((emp, idx) => ({
      id: idx + 1,
      ...emp
    }));

    res.json(employeeList);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET: Get salary data for specific month (requires authentication)
app.get('/api/salary/:month', verifyToken, (req, res) => {
  try {
    const month = req.params.month; // e.g., "2026.06"
    const files = getSalaryFiles();

    if (!files[month]) {
      return res.status(404).json({ error: `No data for month ${month}` });
    }

    const data = readExcelFile(files[month]);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET: Get available months (requires authentication)
app.get('/api/months', verifyToken, (req, res) => {
  try {
    const files = getSalaryFiles();
    const months = Object.keys(files).sort();
    res.json(months);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET: Get unique positions/titles (requires authentication)
app.get('/api/positions', verifyToken, (req, res) => {
  try {
    const files = getSalaryFiles();
    const monthKey = Object.keys(files)[0];

    if (!monthKey) {
      return res.status(404).json({ error: 'No salary files found' });
    }

    const employees = readExcelFile(files[monthKey]);
    const positions = [...new Set(employees.map(emp => emp['__EMPTY_5']).filter(Boolean))].sort();
    res.json(positions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST: Add new employee (admin, hr only)
app.post('/api/add-employee/:month', verifyToken, checkRole(['admin', 'hr']), (req, res) => {
  try {
    const { month } = req.params;
    const { name, position, location, department, personalId, contractType, salary } = req.body;

    const files = getSalaryFiles();
    if (!files[month]) {
      return res.status(404).json({ error: `No data for month ${month}` });
    }

    const filePath = files[month];
    const data = readExcelFile(filePath);

    // Create new employee object matching Excel structure
    const newEmployee = {
      '__EMPTY': department,
      '__EMPTY_1': 'შპს მეგა ჰოლდინგი',
      '__EMPTY_2': contractType,
      '__EMPTY_3': location,
      '__EMPTY_4': name,
      '__EMPTY_5': position,
      '__EMPTY_6': personalId,
      '__EMPTY_7': 'საპენსიოს გარეშე',
      '__EMPTY_8': 0,
      '__EMPTY_9': 0,
      '__EMPTY_10': salary,
      '__EMPTY_11': 0,
      '__EMPTY_12': 0,
      '__EMPTY_13': 0,
      '__EMPTY_14': 0,
      '__EMPTY_15': 0,
      '__EMPTY_16': salary,
      '__EMPTY_17': 0,
      '__EMPTY_18': 0,
      '__EMPTY_19': 0,
      '__EMPTY_20': 0,
      '__EMPTY_21': 0,
      '__EMPTY_22': 0,
      '__EMPTY_23': '',
      '__EMPTY_24': ''
    };

    data.push(newEmployee);

    // Get headers
    const headers = data.length > 0 ? Object.keys(data[0]) : [];

    // Write back to Excel
    const rows = data.map(emp => headers.map(h => emp[h]));
    const workbook = XLSX.readFile(filePath);
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    workbook.Sheets[workbook.SheetNames[0]] = worksheet;
    XLSX.writeFile(workbook, filePath);

    res.json({ success: true, message: 'Employee added successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE: Delete employee (admin, hr only)
app.delete('/api/delete-employee/:month/:employeeId', verifyToken, checkRole(['admin', 'hr']), (req, res) => {
  try {
    const { month, employeeId } = req.params;
    const empIdx = parseInt(employeeId) - 1;

    const files = getSalaryFiles();
    if (!files[month]) {
      return res.status(404).json({ error: `No data for month ${month}` });
    }

    const filePath = files[month];
    const data = readExcelFile(filePath);

    if (empIdx < 0 || empIdx >= data.length) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    // Remove employee from array
    data.splice(empIdx, 1);

    // Get headers
    const headers = data.length > 0 ? Object.keys(data[0]) : [];

    // Write back to Excel
    const rows = data.map(emp => headers.map(h => emp[h]));
    const workbook = XLSX.readFile(filePath);
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    workbook.Sheets[workbook.SheetNames[0]] = worksheet;
    XLSX.writeFile(workbook, filePath);

    res.json({ success: true, message: 'Employee deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT: Update salary entry for employee (admin, hr only)
app.put('/api/salary/:month/:employeeId', verifyToken, checkRole(['admin', 'hr']), (req, res) => {
  try {
    const { month, employeeId } = req.params;
    const { ავანსი, გამომუშავებით, მოჭრილი } = req.body;

    const files = getSalaryFiles();
    if (!files[month]) {
      return res.status(404).json({ error: `No data for month ${month}` });
    }

    const filePath = files[month];
    const data = readExcelFile(filePath);

    const empIdx = parseInt(employeeId) - 1;
    if (empIdx < 0 || empIdx >= data.length) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    // Update fields
    if (ავანსი !== undefined) data[empIdx]['ავანსი (Net)'] = ავანსი;
    if (გამომუშავებით !== undefined) data[empIdx]['გამომუშავებით (Net)'] = გამომუშავებით;
    if (მოჭრილი !== undefined) data[empIdx]['მოჭრილი (net)'] = მოჭრილი;

    // Get headers
    const headers = Object.keys(data[0]);

    // Write back
    const rows = data.map(emp => headers.map(h => emp[h]));

    const workbook = XLSX.readFile(filePath);
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    workbook.Sheets[workbook.SheetNames[0]] = worksheet;
    XLSX.writeFile(workbook, filePath);

    res.json({ success: true, message: 'Updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Serve login.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Start application only if this is the entry point (not imported as module)
if (require.main === module) {
  startApplication().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Failed to start application:', err.message);
    process.exit(1);
  });
}

/**
 * Start the application with proper startup orchestration
 * Orchestrates: validate config → initialize database → start listening
 * Sets up graceful shutdown handlers
 */
async function startApplication() {
  let server;

  try {
    // Execute startup sequence
    server = await startupSequence({
      validateConfig: validateStartupConfig,
      app,
      initDatabase,
      createListener: createListenerAdapter,
      onError: (err) => {
        // eslint-disable-next-line no-console
        console.error('❌ Startup failed:', err.message);
      }
    });

    // Log success
    // eslint-disable-next-line no-console
    console.log(`Salary directory: ${SALARY_DIR}`);

    // Set up graceful shutdown on SIGINT/SIGTERM
    const shutdownHandler = createGracefulShutdown({
      server,
      pool,
      onCleanupError: (err) => {
        // eslint-disable-next-line no-console
        console.error('Cleanup error:', err.message);
      }
    });

    process.on('SIGINT', shutdownHandler);
    process.on('SIGTERM', shutdownHandler);

    return server;
  } catch (err) {
    // Startup failed - clean up partial state
    if (server) {
      try {
        server.close();
      } catch (e) {
        // Ignore close errors during shutdown
      }
    }

    try {
      await pool.end();
    } catch (e) {
      // Ignore pool errors during shutdown
    }

    throw err;
  }
}

// Export for testing
module.exports = { app, pool, startApplication };

