function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(value) {
  const date = new Date(String(value).replace(' ', 'T') + 'Z');
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function votes(likes, dislikes) {
  const likeCount = count(likes);
  const dislikeCount = count(dislikes);
  const likeWord = plural(likeCount, 'лайк', 'лайка', 'лайков');
  const dislikeWord = plural(dislikeCount, 'дизлайк', 'дизлайка', 'дизлайков');
  return `${likeCount} ${likeWord} · ${dislikeCount} ${dislikeWord}`;
}

function noticeHtml(notice) {
  if (!notice?.text) return '';
  const type = notice.type === 'error' ? 'error' : 'ok';
  const role = type === 'error' ? 'alert' : 'status';
  return `<p class="msg ${type}" role="${role}">${esc(notice.text)}</p>`;
}

function loginHref(path) {
  if (path === '/login' || path === '/register') return '/login';
  return `/login?next=${encodeURIComponent(path || '/')}`;
}

function layout({ title, user, path, notice, width, body }) {
  const adminLink = user?.role === 'admin'
    ? `<a href="/admin"${path === '/admin' ? ' class="active"' : ''}>Список роликов</a>`
    : '';
  const uploadLink = user
    ? `<a href="/upload"${path === '/upload' ? ' class="active"' : ''}>Загрузить</a>`
    : '';
  const account = user
    ? `<span class="who">${esc(user.username)}${user.role === 'admin' ? ' · администратор' : ''}</span>
       <form method="post" action="/logout"><button class="link" type="submit">Выйти</button></form>`
    : `<a href="${esc(loginHref(path))}">Войти</a><a href="/register">Регистрация</a>`;

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} — Видео</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="header">
    <a class="brand" href="/">Видео</a>
    <nav class="nav">
      <a href="/"${path === '/' || path.startsWith('/video') ? ' class="active"' : ''}>Каталог</a>
      ${uploadLink}
      ${adminLink}
    </nav>
    <div class="userbox">${account}</div>
  </header>
  <main class="wrap${width ? ` ${width}` : ''}">
    ${noticeHtml(notice)}
    ${body}
  </main>
</body>
</html>`;
}

function catalog({ user, path, notice, videos }) {
  const cards = videos.length
    ? `<div class="grid">${videos.map(card).join('')}</div>`
    : `<p class="empty">Пока нет роликов.${user ? ' <a href="/upload">Загрузите первый</a>.' : ''}</p>`;

  return layout({
    title: 'Каталог',
    user,
    path,
    notice,
    body: `<h1>Ролики</h1>${cards}`,
  });
}

function card(video) {
  const badge = video.restriction === 'users'
    ? '<span class="badge">Только пользователи</span>'
    : '';
  return `<a class="card" href="/video/${video.id}">
    <span class="thumb">${badge}<span class="play" aria-hidden="true"></span></span>
    <span class="card-body">
      <span class="card-title">${esc(video.title)}</span>
      <span class="meta">${esc(video.username)} · ${votes(video.likes, video.dislikes)}</span>
    </span>
  </a>`;
}

function videoPage({ user, path, notice, video, comments, reaction, fileMissing }) {
  const locked = video.restriction === 'users' && !user;
  const likeCount = count(video.likes);
  const dislikeCount = count(video.dislikes);
  let note = '';
  if (!locked && video.restriction === 'users') {
    note = '<p class="note">Просмотр только для вошедших пользователей.</p>';
  }
  if (video.restriction === 'hidden') {
    note = '<p class="note">Ролик скрыт. Его видит только администратор.</p>';
  }

  let player = '';
  if (locked) {
    const next = encodeURIComponent(`/video/${video.id}`);
    player = `<div class="lock">
      <p>Смотреть этот ролик могут только вошедшие пользователи.</p>
      <a class="btn" href="/login?next=${next}">Войти</a>
      <a class="btn secondary" href="/register?next=${next}">Регистрация</a>
    </div>`;
  } else if (fileMissing) {
    player = '<p class="msg error" role="alert">Файл ролика не найден.</p>';
  } else {
    player = `<div class="player"><video controls playsinline preload="metadata" src="/media/${video.id}"></video></div>`;
  }

  const reactions = locked ? '' : reactionBlock(video, user, reaction, likeCount, dislikeCount);
  const thread = locked ? '' : commentsBlock(video, user, comments);
  const description = !locked && video.description
    ? `<p class="desc">${esc(video.description)}</p>`
    : '';

  return layout({
    title: video.title,
    user,
    path,
    notice,
    width: 'medium',
    body: `${player}
      <h1>${esc(video.title)}</h1>
      <p class="meta">${esc(video.username)} · ${esc(formatDate(video.created_at))}</p>
      ${note}
      ${description}
      ${reactions}
      ${thread}`,
  });
}

function reactionBlock(video, user, reaction, likeCount, dislikeCount) {
  if (!user) {
    return `<div class="reactions" id="reactions">
      <span class="count">Лайк · ${likeCount}</span>
      <span class="count">Дизлайк · ${dislikeCount}</span>
      <a class="quiet" href="${esc(loginHref(`/video/${video.id}`))}">Войдите, чтобы поставить лайк или дизлайк</a>
    </div>`;
  }

  const likeClass = reaction === 1 ? ' active' : '';
  const dislikeClass = reaction === -1 ? ' active' : '';
  return `<div class="reactions" id="reactions">
    <form method="post" action="/video/${video.id}/react">
      <input type="hidden" name="value" value="1">
      <button class="btn secondary${likeClass}" type="submit">Лайк · ${likeCount}</button>
    </form>
    <form method="post" action="/video/${video.id}/react">
      <input type="hidden" name="value" value="-1">
      <button class="btn secondary${dislikeClass}" type="submit">Дизлайк · ${dislikeCount}</button>
    </form>
  </div>`;
}

function commentsBlock(video, user, comments) {
  const items = comments.length
    ? comments.map((comment) => `<article class="comment" id="c${comment.id}">
        <p class="meta">${esc(comment.username)} · ${esc(formatDate(comment.created_at))}</p>
        <p class="text">${esc(comment.body)}</p>
      </article>`).join('')
    : '<p class="empty">Пока нет комментариев.</p>';

  const form = user
    ? `<form class="composer" method="post" action="/video/${video.id}/comments">
        <label for="body">Комментарий</label>
        <textarea id="body" name="body" maxlength="1000" required></textarea>
        <button type="submit">Отправить</button>
      </form>`
    : `<p class="note"><a href="${esc(loginHref(`/video/${video.id}`))}">Войдите</a>, чтобы комментировать.</p>`;

  return `<section class="comments" id="comments">
    <h2>Комментарии · ${comments.length}</h2>
    ${form}
    ${items}
  </section>`;
}

function login({ user, path, notice, username, next }) {
  return layout({
    title: 'Вход',
    user,
    path,
    notice,
    width: 'narrow',
    body: `<h1>Вход</h1>
      <form method="post" action="/login" accept-charset="UTF-8">
        <input type="hidden" name="next" value="${esc(next)}">
        <div class="field">
          <label for="username">Имя</label>
          <input id="username" name="username" type="text" autocomplete="username" spellcheck="false" required value="${esc(username)}">
        </div>
        <div class="field">
          <label for="password">Пароль</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required>
        </div>
        <button type="submit">Войти</button>
      </form>
      <p class="note"><a href="/register?next=${encodeURIComponent(next)}">Создать аккаунт</a></p>`,
  });
}

function register({ user, path, notice, username, next }) {
  return layout({
    title: 'Регистрация',
    user,
    path,
    notice,
    width: 'narrow',
    body: `<h1>Регистрация</h1>
      <form method="post" action="/register" accept-charset="UTF-8">
        <input type="hidden" name="next" value="${esc(next)}">
        <div class="field">
          <label for="username">Имя</label>
          <input id="username" name="username" type="text" autocomplete="username" spellcheck="false" minlength="3" maxlength="20" required value="${esc(username)}">
        </div>
        <div class="field">
          <label for="password">Пароль</label>
          <input id="password" name="password" type="password" autocomplete="new-password" minlength="6" maxlength="200" required>
        </div>
        <div class="field">
          <label for="password2">Пароль ещё раз</label>
          <input id="password2" name="password2" type="password" autocomplete="new-password" minlength="6" maxlength="200" required>
        </div>
        <button type="submit">Создать аккаунт</button>
      </form>
      <p class="note"><a href="/login?next=${encodeURIComponent(next)}">Уже есть аккаунт</a></p>`,
  });
}

function upload({ user, path, notice, title, description }) {
  return layout({
    title: 'Загрузка',
    user,
    path,
    notice,
    width: 'medium',
    body: `<h1>Новый ролик</h1>
      <form method="post" action="/upload" enctype="multipart/form-data" accept-charset="UTF-8">
        <div class="field">
          <label for="title">Название</label>
          <input id="title" name="title" type="text" maxlength="100" required value="${esc(title)}">
        </div>
        <div class="field">
          <label for="description">Описание</label>
          <textarea id="description" name="description" maxlength="2000" placeholder="Необязательно">${esc(description)}</textarea>
        </div>
        <div class="field">
          <label for="video">Файл</label>
          <input id="video" name="video" type="file" accept="video/mp4,video/webm,video/ogg,.mp4,.webm,.ogg" required>
          <p class="hint">MP4, WebM или Ogg, до 200 МБ.</p>
        </div>
        <button type="submit">Загрузить</button>
      </form>`,
  });
}

function admin({ user, path, notice, videos }) {
  const table = videos.length
    ? `<div class="table-wrap"><table>
        <thead>
          <tr><th>Название</th><th>Кто загрузил</th><th>Когда</th><th>Ограничение</th></tr>
        </thead>
        <tbody>${videos.map(adminRow).join('')}</tbody>
      </table></div>`
    : '<p class="empty">Пока нет роликов.</p>';

  return layout({
    title: 'Список роликов',
    user,
    path,
    notice,
    body: `<h1>Все ролики</h1>${table}`,
  });
}

function adminRow(video) {
  const options = [
    ['public', 'Открыт'],
    ['users', 'Только пользователи'],
    ['hidden', 'Скрыт'],
  ].map(([value, label]) => {
    const selected = video.restriction === value ? ' selected' : '';
    return `<option value="${value}"${selected}>${label}</option>`;
  }).join('');

  return `<tr>
    <td><a href="/video/${video.id}">${esc(video.title)}</a></td>
    <td>${esc(video.username)}</td>
    <td>${esc(formatDate(video.created_at))}</td>
    <td>
      <form method="post" action="/admin/videos/${video.id}" class="restrict">
        <select name="restriction" aria-label="Ограничение: ${esc(video.title)}">${options}</select>
        <button class="btn secondary small" type="submit">Сохранить</button>
      </form>
    </td>
  </tr>`;
}

function simple({ user, path, notice, title, text }) {
  return layout({
    title,
    user,
    path,
    notice,
    width: 'narrow',
    body: `<h1>${esc(title)}</h1><p>${esc(text)}</p><p class="note"><a href="/">Перейти в каталог</a></p>`,
  });
}

module.exports = {
  catalog,
  videoPage,
  login,
  register,
  upload,
  admin,
  simple,
};
