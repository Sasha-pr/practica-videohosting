// Видеохостинг. Запуск: npm install && npm start
// При первом запуске создаётся администратор: admin / admin

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const db = require('./db');
const render = require('./render');

const PORT = Number(process.env.PORT) || 3000;
const UPLOADS = path.join(__dirname, 'uploads');
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const USERNAME_RE = /^[\p{L}\p{N}_]{3,20}$/u;
const EXTENSIONS = new Set(['.mp4', '.webm', '.ogg']);
const RESTRICTIONS = new Set(['public', 'users', 'hidden']);

fs.mkdirSync(UPLOADS, { recursive: true });

const VIDEO_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogg': 'video/ogg' };

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(String(password), salt, 32);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

const DUMMY_HASH = hashPassword('placeholder-password');

function safeNext(value) {
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== 'string') return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (/[\r\n]/.test(value)) return '/';
  return value;
}

function parseId(value) {
  if (!/^\d+$/.test(String(value))) return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return id;
}

function flash(req, type, text) {
  req.session.flash = { type, text };
}

function takeFlash(req) {
  const notice = req.session.flash || null;
  if (notice) delete req.session.flash;
  return notice;
}

function send(res, status, html) {
  res.status(status).set('Cache-Control', 'no-store').type('html').send(html);
}

function pageData(req) {
  return { user: req.user, path: req.path, notice: takeFlash(req) };
}

function canWatch(user, video) {
  if (!video) return false;
  if (video.restriction === 'public') return true;
  if (video.restriction === 'users') return Boolean(user);
  return Boolean(user && user.role === 'admin');
}

function requireUser(req, res, next) {
  if (req.user) return next();
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.role !== 'admin') {
    return send(res, 403, render.simple({
      ...pageData(req),
      title: 'Нет доступа',
      text: 'Эта страница только для администратора.',
    }));
  }
  next();
}

function removeFile(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

function looksLikeVideo(filePath, ext) {
  const handle = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const read = fs.readSync(handle, buf, 0, 16, 0);
    if (read < 12) return false;
    if (ext === '.webm') return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    if (ext === '.ogg') return buf.toString('ascii', 0, 4) === 'OggS';
    return buf.toString('ascii', 4, 8) === 'ftyp';
  } finally {
    fs.closeSync(handle);
  }
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, crypto.randomBytes(16).toString('hex') + ext);
    },
  }),
  limits: { fileSize: MAX_VIDEO_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const mimeOk = !mime || mime === 'application/octet-stream' || mime.startsWith('video/');
    if (EXTENSIONS.has(ext) && mimeOk) return cb(null, true);
    cb(Object.assign(new Error('Неподдерживаемый формат'), { code: 'BAD_TYPE' }));
  },
});

function ensureAdmin() {
  if (db.getUserByUsername('admin')) return;
  db.createUser('admin', hashPassword('admin'), 'admin');
  console.log('Создан администратор: admin / admin');
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; media-src 'self'; img-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: false, dotfiles: 'deny' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(session({
  name: 'sid',
  secret: 'practica-video-host',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 },
}));
app.use((req, res, next) => {
  const id = req.session.userId;
  req.user = id ? db.getUserById(id) : null;
  if (id && !req.user) delete req.session.userId;
  next();
});

app.get('/', (req, res) => {
  send(res, 200, render.catalog({ ...pageData(req), videos: db.listCatalog() }));
});

app.get('/video/:id', (req, res) => {
  const id = parseId(req.params.id);
  const video = id && db.getVideo(id);
  if (!video || (video.restriction === 'hidden' && req.user?.role !== 'admin')) {
    return send(res, 404, render.simple({
      ...pageData(req),
      title: 'Ролик не найден',
      text: 'Такого ролика нет.',
    }));
  }
  const fileMissing = !canWatch(req.user, video)
    ? false
    : !fs.existsSync(path.join(UPLOADS, video.filename));
  send(res, 200, render.videoPage({
    ...pageData(req),
    video,
    comments: canWatch(req.user, video) ? db.listComments(id) : [],
    reaction: req.user && canWatch(req.user, video) ? db.getReaction(id, req.user.id) : 0,
    fileMissing,
  }));
});

app.post('/video/:id/react', requireUser, (req, res) => {
  const id = parseId(req.params.id);
  const video = id && db.getVideo(id);
  if (!video || !canWatch(req.user, video)) {
    return send(res, 404, render.simple({
      ...pageData(req),
      title: 'Ролик не найден',
      text: 'Такого ролика нет.',
    }));
  }
  const value = req.body.value === '1' ? 1 : req.body.value === '-1' ? -1 : 0;
  if (value) db.setReaction(id, req.user.id, value);
  res.redirect(`/video/${id}#reactions`);
});

app.post('/video/:id/comments', requireUser, (req, res) => {
  const id = parseId(req.params.id);
  const video = id && db.getVideo(id);
  if (!video || !canWatch(req.user, video)) {
    return send(res, 404, render.simple({
      ...pageData(req),
      title: 'Ролик не найден',
      text: 'Такого ролика нет.',
    }));
  }
  const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim();
  if (!body) {
    flash(req, 'error', 'Комментарий пустой.');
    return res.redirect(`/video/${id}#comments`);
  }
  if (body.length > 1000) {
    flash(req, 'error', 'Комментарий длиннее 1000 символов.');
    return res.redirect(`/video/${id}#comments`);
  }
  const commentId = db.addComment(id, req.user.id, body);
  res.redirect(`/video/${id}#c${commentId}`);
});

app.get('/media/:id', (req, res) => {
  const id = parseId(req.params.id);
  const video = id && db.getVideo(id);
  if (!video || !/^[a-f0-9]{32}\.(mp4|webm|ogg)$/.test(video.filename)) {
    return res.status(404).end();
  }
  if (!canWatch(req.user, video)) {
    return res.status(video.restriction === 'hidden' ? 404 : 403).end();
  }
  const full = path.resolve(UPLOADS, video.filename);
  if (!full.startsWith(path.resolve(UPLOADS) + path.sep) || !fs.existsSync(full)) {
    return res.status(404).end();
  }
  const ext = path.extname(video.filename).toLowerCase();
  res.set('Cache-Control', 'private');
  res.type(VIDEO_TYPES[ext]);
  res.sendFile(video.filename, { root: UPLOADS, dotfiles: 'deny' });
});

app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  const next = safeNext(req.query.next);
  send(res, 200, render.login({ ...pageData(req), username: '', next }));
});

app.post('/login', (req, res, next) => {
  if (req.user) return res.redirect('/');
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const destination = safeNext(req.body.next);
  const account = db.getUserByUsername(username);
  const ok = password.length > 0 && password.length <= 200
    && checkPassword(password, account ? account.password_hash : DUMMY_HASH);
  if (!account || !ok) {
    return send(res, 401, render.login({
      user: null,
      path: '/login',
      notice: { type: 'error', text: 'Неверное имя или пароль.' },
      username,
      next: destination,
    }));
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = account.id;
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      res.redirect(destination);
    });
  });
});

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/');
  send(res, 200, render.register({
    ...pageData(req),
    username: '',
    next: safeNext(req.query.next),
  }));
});

app.post('/register', (req, res, next) => {
  if (req.user) return res.redirect('/');
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const password2 = String(req.body.password2 || '');
  const destination = safeNext(req.body.next);
  const fail = (text) => send(res, 400, render.register({
    user: null,
    path: '/register',
    notice: { type: 'error', text },
    username,
    next: destination,
  }));

  if (!USERNAME_RE.test(username)) return fail('Имя: от 3 до 20 букв, цифр или _.');
  if (password.length < 6 || password.length > 200) return fail('Пароль: от 6 до 200 символов.');
  if (password !== password2) return fail('Пароли не совпадают.');
  if (db.getUserByUsername(username)) return fail('Такое имя уже занято.');

  const id = db.createUser(username, hashPassword(password), 'user');
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = id;
    req.session.flash = { type: 'ok', text: 'Аккаунт создан.' };
    req.session.save((saveErr) => {
      if (saveErr) return next(saveErr);
      res.redirect(destination);
    });
  });
});

app.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('sid', { path: '/' });
    res.redirect('/');
  });
});

app.get('/upload', requireUser, (req, res) => {
  send(res, 200, render.upload({ ...pageData(req), title: '', description: '' }));
});

app.post('/upload', requireUser, (req, res, next) => {
  upload.single('video')(req, res, (err) => {
    const title = String(req.body?.title || '').replace(/\s+/g, ' ').trim();
    const description = String(req.body?.description || '').replace(/\r\n/g, '\n').trim();
    const fail = (status, text) => {
      removeFile(req.file?.path);
      send(res, status, render.upload({
        ...pageData(req),
        notice: { type: 'error', text },
        title,
        description,
      }));
    };

    if (err?.code === 'LIMIT_FILE_SIZE') return fail(413, 'Файл больше 200 МБ.');
    if (err?.code === 'BAD_TYPE') return fail(400, 'Нужен файл MP4, WebM или Ogg.');
    if (err) {
      removeFile(req.file?.path);
      return next(err);
    }
    if (!req.file) return fail(400, 'Выберите видеофайл.');
    if (!title) return fail(400, 'Введите название.');
    if (title.length > 100) return fail(400, 'Название длиннее 100 символов.');
    if (description.length > 2000) return fail(400, 'Описание длиннее 2000 символов.');

    const ext = path.extname(req.file.filename).toLowerCase();
    if (!looksLikeVideo(req.file.path, ext)) {
      return fail(400, 'Файл не похож на видео MP4, WebM или Ogg.');
    }

    let id;
    try {
      id = db.createVideo({
        userId: req.user.id,
        title,
        description,
        filename: req.file.filename,
      });
    } catch (error) {
      removeFile(req.file.path);
      return next(error);
    }
    flash(req, 'ok', 'Ролик загружен.');
    res.redirect(`/video/${id}`);
  });
});

app.get('/admin', requireAdmin, (req, res) => {
  send(res, 200, render.admin({ ...pageData(req), videos: db.listAll() }));
});

app.post('/admin/videos/:id', requireAdmin, (req, res) => {
  const id = parseId(req.params.id);
  const restriction = String(req.body.restriction || '');
  if (!id || !RESTRICTIONS.has(restriction) || !db.setRestriction(id, restriction)) {
    flash(req, 'error', 'Не удалось сохранить ограничение.');
  } else {
    flash(req, 'ok', 'Ограничение сохранено.');
  }
  res.redirect('/admin');
});

app.get('/favicon.ico', (req, res) => res.status(204).end());

app.use((req, res) => {
  send(res, 404, render.simple({
    ...pageData(req),
    title: 'Страница не найдена',
    text: 'Такой страницы нет.',
  }));
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  const tooLarge = err?.type === 'entity.too.large';
  send(res, tooLarge ? 413 : 500, render.simple({
    user: req.user || null,
    path: req.path || '/',
    notice: null,
    title: tooLarge ? 'Слишком большой запрос' : 'Ошибка',
    text: tooLarge ? 'Данные формы слишком большие.' : 'Что-то пошло не так. Попробуйте ещё раз.',
  }));
});

ensureAdmin();

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Видеохостинг: http://127.0.0.1:${PORT}`);
  console.log('Администратор: admin / admin');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Порт ${PORT} уже занят.`);
  else console.error(err);
  process.exit(1);
});
