// Navigation, session and routing.
const ROUTES = { dashboard: dashboardPage, applications: applicationsPage, profiles: profilesPage, answers: answersPage, settings: settingsPage };
$('#brand').innerHTML = LOGO(26) + 'Bid Assistant';
$('#logout').innerHTML = icon('logout');
$('#links').innerHTML = Object.keys(ROUTES).map((k) => `<a href="#${k}">${icon(k)}${cap(k)}${k === 'answers' ? '<b id="badge" hidden></b>' : ''}</a>`).join('');

function setBadge(n) { $('#badge').hidden = !n; $('#badge').textContent = n; }
async function logout() { session.token = ''; await chrome.storage.local.remove('token'); route(); }

async function route() {
  if (!session.token) return loginPage();
  const key = location.hash.slice(1) in ROUTES ? location.hash.slice(1) : 'dashboard';
  document.body.classList.remove('out');
  $('#who').textContent = session.username;
  $('#whoAv').textContent = initials(session.username);
  $$('#links a').forEach((a) => { const on = a.hash === '#' + key; a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
  scrollTo(0, 0);
  try {
    await ROUTES[key]();
    if (key !== 'answers' && key !== 'dashboard') setBadge(await countUnanswered());
  } catch (e) {
    if (!session.token) return;
    view.innerHTML = `<div class="head"><h1>${cap(key)}</h1></div><div class="panel blank"><p>${esc(e.message)}</p><button class="btn" id="again">Retry</button></div>`;
    $('#again').onclick = route;
  }
}

$('#logout').onclick = logout;
window.addEventListener('hashchange', route);
chrome.storage.local.get(['apiBase', 'token', 'username']).then((saved) => { Object.assign(session, saved); route(); });
