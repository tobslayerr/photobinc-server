const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Setting = require('../models/Setting');

const COOKIE_NAME = 'pb_session';

function signSession(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET || 'photobinc_dev_secret', {
    expiresIn: '12h',
  });
}

function getSessionFromReq(req) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return null;
  try {
    return jwt.verify(token, process.env.JWT_SECRET || 'photobinc_dev_secret');
  } catch {
    return null;
  }
}

function safeTokenEqual(input, expected) {
  const a = Buffer.from(String(input || '').trim(), 'utf8');
  const b = Buffer.from(String(expected || '').trim(), 'utf8');
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function extractBridgeToken(req) {
  const headerToken = req.headers['x-bridge-token'];
  if (headerToken) return String(headerToken).trim();

  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }

  if (req.query?.bridge_token) return String(req.query.bridge_token).trim();
  if (req.body?.bridge_token) return String(req.body.bridge_token).trim();
  return '';
}

function requireAuth(allowedRoles = ['admin']) {
  return (req, res, next) => {
    const user = getSessionFromReq(req);
    if (!user || !allowedRoles.includes(user.role)) {
      if (req.xhr || req.headers.accept?.includes('application/json')) {
        return res.status(401).json({ success: false, message: 'Sesi habis, silakan login ulang.' });
      }
      const nextUrl = encodeURIComponent(req.originalUrl || '/admin/sales');
      return res.redirect(`/login?next=${nextUrl}`);
    }
    req.user = user;
    res.locals.user = user;
    next();
  };
}

async function requireBridgeAuth(req, res, next) {
  try {
    const incomingToken = extractBridgeToken(req);
    if (!incomingToken) {
      return res.status(401).json({
        success: false,
        message: 'Token Print Bridge wajib dikirim melalui header x-bridge-token.',
      });
    }

    const setting = await Setting.getGlobal();
    const envToken = (process.env.PRINT_BRIDGE_TOKEN || '').trim();
    const matchedDb = safeTokenEqual(incomingToken, setting.print_bridge_token);
    const matchedEnv = envToken ? safeTokenEqual(incomingToken, envToken) : false;

    if (!matchedDb && !matchedEnv) {
      return res.status(401).json({
        success: false,
        message: 'Token Print Bridge tidak valid.',
      });
    }

    req.bridgeSetting = setting;
    return next();
  } catch (err) {
    console.error('[Bridge Auth Error]', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal memverifikasi token Print Bridge.',
    });
  }
}

function renderLogin(req, res) {
  const user = getSessionFromReq(req);
  if (user) {
    return res.redirect(user.role === 'admin' ? '/admin/sales' : '/operator');
  }
  res.render('login', {
    error: req.query.err || '',
    nextUrl: req.query.next || '',
  });
}

function handleLogin(req, res) {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const nextUrl = String(req.body.next || '').trim();

  const adminUser = process.env.ADMIN_USERNAME || 'admin';
  const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
  const opUser = process.env.OPERATOR_USERNAME || 'operator';
  const opPass = process.env.OPERATOR_PASSWORD || 'operator123';

  let role = null;
  if (username === adminUser && password === adminPass) {
    role = 'admin';
  } else if (username === opUser && password === opPass) {
    role = 'operator';
  }

  if (!role) {
    return res.render('login', {
      error: 'Username atau password salah.',
      nextUrl,
    });
  }

  const token = signSession({ username, role });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 12 * 60 * 60 * 1000,
  });

  if (nextUrl && nextUrl.startsWith('/') && !nextUrl.startsWith('//')) {
    if (role === 'operator' && nextUrl.startsWith('/admin')) {
      return res.redirect('/operator');
    }
    return res.redirect(nextUrl);
  }

  return res.redirect(role === 'admin' ? '/admin/sales' : '/operator');
}

function handleLogout(req, res) {
  res.clearCookie(COOKIE_NAME);
  return res.redirect('/login');
}

module.exports = {
  requireAuth,
  requireBridgeAuth,
  getSessionFromReq,
  renderLogin,
  handleLogin,
  handleLogout,
};