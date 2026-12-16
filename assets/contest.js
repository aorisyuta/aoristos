/* =========================================================
   contest.js — AorXC（大会）フロントエンド
   Cloudflare Workers + Durable Objects（workers/contest-worker）と連携。
   SITE_CONFIG.contestApiUrl が未設定の場合は、ブラウザ内ローカル動作確認モードで
   数Ⅰ問題セット・提出・管理者全解答閲覧・採点返却をそのまま体験できます。
   ========================================================= */
(function () {
  'use strict';

  var CFG = window.SITE_CONFIG || {};
  var LS_NAME = 'aorxc_participant_name';
  var LS_TOKEN = 'aorxc_client_token';
  var LS_RECEIPTS = 'aorxc_receipts_v1';
  var LS_API = 'aorxc_api_override';
  var LS_LOCAL_DB = 'aorxc_local_demo_db_v1';
  var LOCAL_ADMIN_PW = 'aoristos';

  var state = {
    apiUrl: '',
    isLocal: false,
    contests: [],
    currentContestId: '',
    currentContest: null,
    problems: [],
    drafts: {}, // problemId -> { text, image }
    adminKey: '',
    adminAuthed: false,
    adminSubmissions: [],
    editingContestId: null, // null = new, string = edit
    editorProblems: []
  };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function statusInfo(st) {
    if (st === 'open') return { text: '受付中', cls: 'badge-open' };
    if (st === 'closed') return { text: '受付終了（採点中）', cls: 'badge-closed' };
    if (st === 'graded') return { text: '採点結果公開中', cls: 'badge-graded' };
    return { text: '下書き', cls: 'badge-draft' };
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toastMsg');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, 2800);
  }

  function getClientToken() {
    var t = localStorage.getItem(LS_TOKEN);
    if (!t) {
      t = 'ct_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem(LS_TOKEN, t);
    }
    return t;
  }

  function getSavedReceipt(contestId) {
    try {
      var map = JSON.parse(localStorage.getItem(LS_RECEIPTS) || '{}');
      return map[contestId] || '';
    } catch (e) { return ''; }
  }

  function saveReceipt(contestId, code) {
    try {
      var map = JSON.parse(localStorage.getItem(LS_RECEIPTS) || '{}');
      map[contestId] = code;
      localStorage.setItem(LS_RECEIPTS, JSON.stringify(map));
    } catch (e) {}
  }

  function renderMath(el) {
    if (!el || typeof window.renderMathInElement !== 'function') return;
    try {
      window.renderMathInElement(el, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
          { left: '\\[', right: '\\]', display: true }
        ],
        throwOnError: false
      });
    } catch (e) {}
  }

  function formatStatementHtml(text) {
    return esc(text || '')
      .split(/\n{2,}/)
      .map(function (para) {
        return '<p>' + para.replace(/\n/g, '<br>') + '</p>';
      })
      .join('');
  }

  /* =========================================================
     ローカル動作確認用 仮想バックエンド（API URL 未設定時）
     ========================================================= */
  function createSeedDb() {
    var now = Date.now();
    return {
      contests: [
        {
          id: 'c_aorxc_math1',
          title: 'AorXC 数学Ⅰ 試行大会',
          description: 'Aoristos 主催の数学コンテスト「AorXC」の動作確認用セットです（範囲：数学Ⅰ）。名前を入力して解答を送信してください。提出された解答は運営側で採点し、得点と講評を返却します。',
          status: 'open',
          created_at: now,
          updated_at: now
        }
      ],
      problems: [
        {
          id: 'p_math1_1',
          contest_id: 'c_aorxc_math1',
          sort_order: 1,
          code: '第1問',
          title: '2次関数の最大・最小と場合分け',
          max_score: 20,
          answer_hint: 'a の値の範囲ごとに場合分けし、最小値とそれを与える x を記述してください。',
          statement: '定数 $a$ に対して、2次関数\n$$f(x) = x^2 - 2ax + 3a + 1 \\quad (0 \\le x \\le 2)$$\nを考える。\n\n(1) 関数 $f(x)$ の最小値 $m(a)$ を $a$ を用いて表せ。\n(2) 最小値 $m(a)$ が最大となるような $a$ の値と、そのときの $m(a)$ の値を求めよ。'
        },
        {
          id: 'p_math1_2',
          contest_id: 'c_aorxc_math1',
          sort_order: 2,
          code: '第2問',
          title: '三角比と三角形の計量',
          max_score: 20,
          answer_hint: '余弦定理・正弦定理・角の二等分線の性質などを用い、途中の計算過程も書いてください。',
          statement: '$\\triangle ABC$ において、$AB = 5,\\; BC = 7,\\; CA = 8$ とする。\n\n(1) $\\cos A$ の値と $\\triangle ABC$ の面積 $S$ を求めよ。\n(2) $\\triangle ABC$ の外接円の半径 $R$ と内接円の半径 $r$ を求めよ。\n(3) $\\angle A$ の二等分線と辺 $BC$ の交点を $D$ とするとき、線分 $AD$ の長さを求めよ。'
        },
        {
          id: 'p_math1_3',
          contest_id: 'c_aorxc_math1',
          sort_order: 3,
          code: '第3問',
          title: '実数の対称式と不等式',
          max_score: 20,
          answer_hint: '途中式や等号成立条件も含めて記述してください。',
          statement: '正の実数 $x, y$ が $x + y = 4$ を満たすとする。\n\n(1) $x^2 + y^2$ の最小値と、そのときの $x, y$ の値を求めよ。\n(2) $\\dfrac{1}{x} + \\dfrac{1}{y}$ の最小値を求めよ。\n(3) $x^3 + y^3 + 3xy$ の取り得る値の範囲を求めよ。'
        }
      ],
      submissions: []
    };
  }

  function loadLocalDb() {
    try {
      var raw = localStorage.getItem(LS_LOCAL_DB);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.contests) && parsed.contests.length) return parsed;
      }
    } catch (e) {}
    var seed = createSeedDb();
    localStorage.setItem(LS_LOCAL_DB, JSON.stringify(seed));
    return seed;
  }

  function saveLocalDb(db) {
    localStorage.setItem(LS_LOCAL_DB, JSON.stringify(db));
  }

  function makeCode() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = 'AOR-';
    for (var i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function localApi(method, path, body, adminKey) {
    var db = loadLocalDb();
    var isAdmin = adminKey === LOCAL_ADMIN_PW;
    var ok = function (data) { return Promise.resolve(data); };
    var fail = function (msg) { return Promise.reject(new Error(msg)); };

    if (method === 'POST' && path === '/api/admin/verify') {
      return isAdmin ? ok({ ok: true }) : fail('管理者パスワードが一致しません（ローカル動作確認モードの初期パスワードは "aoristos" です）');
    }

    if (method === 'GET' && path === '/api/contests') {
      var list = db.contests.filter(function (c) { return isAdmin || c.status !== 'draft'; }).map(function (c) {
        var ps = db.problems.filter(function (p) { return p.contest_id === c.id; });
        var ss = db.submissions.filter(function (s) { return s.contest_id === c.id; });
        var users = new Set(ss.map(function (s) { return s.receipt_code; }));
        return Object.assign({}, c, {
          problem_count: ps.length,
          total_max_score: ps.reduce(function (a, b) { return a + Number(b.max_score || 0); }, 0),
          participant_count: users.size,
          submission_count: ss.length,
          pending_count: ss.filter(function (s) { return s.status === 'pending'; }).length
        });
      });
      return ok({ contests: list });
    }

    var m = path.match(/^\/api\/contests\/([^/?]+)$/);
    if (method === 'GET' && m) {
      var cid = decodeURIComponent(m[1]);
      var c = db.contests.find(function (x) { return x.id === cid; });
      if (!c) return fail('大会が見つかりません');
      var ps = db.problems.filter(function (p) { return p.contest_id === cid; }).sort(function (a, b) { return a.sort_order - b.sort_order; });
      return ok({ contest: c, problems: ps });
    }

    m = path.match(/^\/api\/contests\/([^/]+)\/submit$/);
    if (method === 'POST' && m) {
      var cid2 = decodeURIComponent(m[1]);
      var c2 = db.contests.find(function (x) { return x.id === cid2; });
      if (!c2) return fail('大会が見つかりません');
      if (c2.status !== 'open') return fail('この大会は現在、解答を受け付けていません');
      var name = String((body && body.participant_name) || '').trim();
      if (!name) return fail('名前を入力してください（必須）');
      var ans = (body && Array.isArray(body.answers)) ? body.answers : [];
      var receipt = String((body && body.receipt_code) || '').trim().toUpperCase() || makeCode();
      var now = Date.now();
      var saved = 0;
      ans.forEach(function (a) {
        var txt = String(a.answer_text || '').trim();
        var img = String(a.image_data || '').trim();
        if (!txt && !img) return;
        var ex = db.submissions.find(function (s) {
          return s.contest_id === cid2 && s.problem_id === a.problem_id && s.receipt_code === receipt;
        });
        if (ex) {
          ex.participant_name = name;
          ex.answer_text = txt;
          ex.image_data = img;
          ex.status = 'pending';
          ex.score = null;
          ex.feedback = '';
          ex.submitted_at = now;
          ex.graded_at = null;
        } else {
          db.submissions.push({
            id: 's_' + Math.random().toString(36).slice(2, 10),
            contest_id: cid2,
            problem_id: a.problem_id,
            participant_name: name,
            receipt_code: receipt,
            client_token: getClientToken(),
            answer_text: txt,
            image_data: img,
            status: 'pending',
            score: null,
            feedback: '',
            submitted_at: now,
            graded_at: null
          });
        }
        saved++;
      });
      if (!saved) return fail('解答を 1 問以上入力してください');
      saveLocalDb(db);
      return ok({ ok: true, receipt_code: receipt, participant_name: name, saved_count: saved, submitted_at: now });
    }

    m = path.match(/^\/api\/contests\/([^/]+)\/my-submissions(?:\?(.*))?$/);
    if (method === 'GET' && m) {
      var cid3 = decodeURIComponent(m[1]);
      var qs = new URLSearchParams(m[2] || '');
      var rc = (qs.get('receipt') || '').trim().toUpperCase();
      var tok = getClientToken();
      var pMap = {};
      db.problems.forEach(function (p) { pMap[p.id] = p; });
      var subs = db.submissions.filter(function (s) {
        if (s.contest_id !== cid3) return false;
        return rc ? s.receipt_code === rc : s.client_token === tok;
      }).map(function (s) {
        var p = pMap[s.problem_id] || {};
        return Object.assign({}, s, {
          problem_code: p.code || '',
          problem_title: p.title || '',
          max_score: p.max_score || 0,
          sort_order: p.sort_order || 99
        });
      }).sort(function (a, b) { return a.sort_order - b.sort_order; });
      return ok({ submissions: subs });
    }

    m = path.match(/^\/api\/contests\/([^/]+)\/results$/);
    if (method === 'GET' && m) {
      var cid4 = decodeURIComponent(m[1]);
      var c4 = db.contests.find(function (x) { return x.id === cid4; });
      if (!c4) return fail('大会が見つかりません');
      if (c4.status !== 'graded' && !isAdmin) return ok({ contest_status: c4.status, published: false, rankings: [] });
      var ps4 = db.problems.filter(function (p) { return p.contest_id === cid4; }).sort(function (a, b) { return a.sort_order - b.sort_order; });
      var ss4 = db.submissions.filter(function (s) { return s.contest_id === cid4; });
      var byU = {};
      ss4.forEach(function (s) {
        if (!byU[s.receipt_code]) {
          byU[s.receipt_code] = { participant_name: s.participant_name, scores: {}, total: 0, graded_count: 0, submitted_count: 0, last_submitted_at: s.submitted_at };
        }
        var u = byU[s.receipt_code];
        u.submitted_count++;
        u.last_submitted_at = Math.max(u.last_submitted_at, s.submitted_at);
        if (s.status === 'graded' && s.score != null) {
          u.scores[s.problem_id] = Number(s.score);
          u.total += Number(s.score);
          u.graded_count++;
        }
      });
      var rankings = Object.values(byU).sort(function (a, b) { return b.total - a.total || a.last_submitted_at - b.last_submitted_at; });
      return ok({ contest_status: c4.status, published: true, problems: ps4, rankings: rankings });
    }

    if (method === 'POST' && path === '/api/admin/contests') {
      if (!isAdmin) return fail('管理者認証が必要です');
      var title = String(body.title || '').trim();
      if (!title) return fail('大会タイトルを入力してください');
      var id = 'c_' + Math.random().toString(36).slice(2, 10);
      var tNow = Date.now();
      db.contests.unshift({ id: id, title: title, description: String(body.description || '').trim(), status: body.status || 'open', created_at: tNow, updated_at: tNow });
      (body.problems || []).forEach(function (p, i) {
        db.problems.push({
          id: p.id || ('p_' + Math.random().toString(36).slice(2, 10)),
          contest_id: id,
          sort_order: i + 1,
          code: p.code || ('第' + (i + 1) + '問'),
          title: p.title || '',
          statement: p.statement || '',
          answer_hint: p.answer_hint || '',
          max_score: Math.max(1, Math.round(Number(p.max_score) || 10))
        });
      });
      saveLocalDb(db);
      return ok({ ok: true, id: id });
    }

    m = path.match(/^\/api\/admin\/contests\/([^/]+)$/);
    if (method === 'PATCH' && m) {
      if (!isAdmin) return fail('管理者認証が必要です');
      var cid5 = decodeURIComponent(m[1]);
      var c5 = db.contests.find(function (x) { return x.id === cid5; });
      if (!c5) return fail('大会が見つかりません');
      if (body.title != null) c5.title = String(body.title).trim();
      if (body.description != null) c5.description = String(body.description).trim();
      if (body.status != null) c5.status = body.status;
      c5.updated_at = Date.now();
      if (Array.isArray(body.problems)) {
        db.problems = db.problems.filter(function (p) { return p.contest_id !== cid5; });
        body.problems.forEach(function (p, i) {
          db.problems.push({
            id: p.id || ('p_' + Math.random().toString(36).slice(2, 10)),
            contest_id: cid5,
            sort_order: i + 1,
            code: p.code || ('第' + (i + 1) + '問'),
            title: p.title || '',
            statement: p.statement || '',
            answer_hint: p.answer_hint || '',
            max_score: Math.max(1, Math.round(Number(p.max_score) || 10))
          });
        });
      }
      saveLocalDb(db);
      return ok({ ok: true });
    }
    if (method === 'DELETE' && m) {
      if (!isAdmin) return fail('管理者認証が必要です');
      var cidDel = decodeURIComponent(m[1]);
      db.contests = db.contests.filter(function (c) { return c.id !== cidDel; });
      db.problems = db.problems.filter(function (p) { return p.contest_id !== cidDel; });
      db.submissions = db.submissions.filter(function (s) { return s.contest_id !== cidDel; });
      saveLocalDb(db);
      return ok({ ok: true });
    }

    m = path.match(/^\/api\/admin\/contests\/([^/]+)\/submissions$/);
    if (method === 'GET' && m) {
      if (!isAdmin) return fail('管理者認証が必要です');
      var cid6 = decodeURIComponent(m[1]);
      var pMap6 = {};
      db.problems.forEach(function (p) { pMap6[p.id] = p; });
      var rows6 = db.submissions.filter(function (s) { return s.contest_id === cid6; }).map(function (s) {
        var p = pMap6[s.problem_id] || {};
        return Object.assign({}, s, {
          problem_code: p.code || '',
          problem_title: p.title || '',
          max_score: p.max_score || 0,
          sort_order: p.sort_order || 99
        });
      }).sort(function (a, b) { return a.sort_order - b.sort_order || a.submitted_at - b.submitted_at; });
      return ok({ submissions: rows6 });
    }

    m = path.match(/^\/api\/admin\/submissions\/([^/]+)\/grade$/);
    if (method === 'PATCH' && m) {
      if (!isAdmin) return fail('管理者認証が必要です');
      var sid = decodeURIComponent(m[1]);
      var sub = db.submissions.find(function (s) { return s.id === sid; });
      if (!sub) return fail('解答が見つかりません');
      sub.score = Math.round(Number(body.score));
      sub.feedback = String(body.feedback || '').trim();
      sub.status = 'graded';
      sub.graded_at = Date.now();
      saveLocalDb(db);
      return ok({ ok: true, id: sid, score: sub.score, feedback: sub.feedback, graded_at: sub.graded_at });
    }

    m = path.match(/^\/api\/admin\/contests\/([^/]+)\/publish-results$/);
    if (method === 'POST' && m) {
      if (!isAdmin) return fail('管理者認証が必要です');
      var cid7 = decodeURIComponent(m[1]);
      var c7 = db.contests.find(function (x) { return x.id === cid7; });
      if (c7) { c7.status = 'graded'; c7.updated_at = Date.now(); saveLocalDb(db); }
      return ok({ ok: true });
    }

    return fail('Not Found');
  }

  /* =========================================================
     API 呼び出しラッパー
     ========================================================= */
  function api(method, path, body) {
    if (state.isLocal) {
      return localApi(method, path, body, state.adminKey);
    }
    var headers = { 'X-Client-Token': getClientToken() };
    if (state.adminKey) headers['X-Admin-Key'] = state.adminKey;
    var opts = { method: method, headers: headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(state.apiUrl + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || ('通信エラー (' + res.status + ')'));
        return data;
      });
    });
  }

  /* =========================================================
     画像圧縮（手書き解答の写真アップロード用）
     ========================================================= */
  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('画像の読み込みに失敗しました')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('画像形式が非対応です')); };
        img.onload = function () {
          var maxDim = 1280;
          var w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) { h = Math.round(h * maxDim / w); w = maxDim; }
            else { w = Math.round(w * maxDim / h); h = maxDim; }
          }
          var canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          var url = canvas.toDataURL('image/jpeg', 0.78);
          if (url.length > 360000) url = canvas.toDataURL('image/jpeg', 0.55);
          if (url.length > 360000) return reject(new Error('画像サイズが大きすぎます'));
          resolve(url);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* =========================================================
     バナー・タブ制御
     ========================================================= */
  function renderBanner() {
    var el = $('modeBanner');
    if (!el) return;
    if (state.isLocal) {
      el.innerHTML =
        '<div><strong>ローカル動作確認モード</strong>（ブラウザ内に一時保存中）— ' +
        '管理者パスワード: <code>aoristos</code>。本番サーバーへ接続するには <code>assets/config.js</code> の <code>contestApiUrl</code> に Worker URL を設定してください。</div>' +
        '<div class="contest-banner-actions">' +
          '<button type="button" class="c-btn c-btn-sec c-btn-sm" id="btnSetApiUrl">Worker URL を接続</button>' +
        '</div>';
      el.hidden = false;
      $('btnSetApiUrl').onclick = function () {
        var u = prompt('デプロイ済みの aoristos-contest Worker URL を入力してください（空欄でローカルモードに戻る）', state.apiUrl);
        if (u == null) return;
        u = u.trim().replace(/\/+$/, '');
        if (u) localStorage.setItem(LS_API, u);
        else localStorage.removeItem(LS_API);
        location.reload();
      };
      $('adminLoginHint').textContent = 'ローカル動作確認モードでは初期パスワード "aoristos" でログインできます。';
    } else {
      el.hidden = true;
    }
  }

  function switchTab(name) {
    var tabs = [
      ['participate', 'tabParticipate', 'panelParticipate'],
      ['results', 'tabResults', 'panelResults'],
      ['admin', 'tabAdmin', 'panelAdmin']
    ];
    tabs.forEach(function (t) {
      var active = t[0] === name;
      $(t[1]).setAttribute('aria-selected', active ? 'true' : 'false');
      $(t[2]).hidden = !active;
    });
    if (name === 'results') loadResultsTab();
    if (name === 'admin' && state.adminAuthed) loadAdminSubmissions();
  }

  /* =========================================================
     大会一覧・詳細の読み込みと描画
     ========================================================= */
  function loadContests(preferredId) {
    return api('GET', '/api/contests').then(function (data) {
      state.contests = data.contests || [];
      var sel = $('contestSelect');
      if (!state.contests.length) {
        sel.innerHTML = '<option value="">大会がありません</option>';
        $('problemList').innerHTML = '<p style="color:var(--ink-2)">現在公開されている大会はありません。</p>';
        return;
      }
      sel.innerHTML = state.contests.map(function (c) {
        var st = statusInfo(c.status);
        return '<option value="' + esc(c.id) + '">' + esc(c.title) + '（' + st.text + '）</option>';
      }).join('');

      var targetId = preferredId || state.currentContestId;
      if (!state.contests.some(function (c) { return c.id === targetId; })) {
        targetId = state.contests[0].id;
      }
      state.currentContestId = targetId;
      sel.value = targetId;
      return loadContestDetail(targetId);
    }).catch(function (err) {
      toast(err.message);
    });
  }

  function loadContestDetail(contestId) {
    return api('GET', '/api/contests/' + encodeURIComponent(contestId)).then(function (data) {
      state.currentContest = data.contest;
      state.problems = data.problems || [];
      state.drafts = {};

      var c = data.contest;
      var st = statusInfo(c.status);
      var badge = $('contestStatusBadge');
      badge.textContent = st.text;
      badge.className = 'badge ' + st.cls;

      var totalScore = state.problems.reduce(function (a, p) { return a + Number(p.max_score || 0); }, 0);
      var meta = state.contests.find(function (x) { return x.id === c.id; }) || {};
      $('contestMetaStats').textContent = '全 ' + state.problems.length + ' 問 / 合計 ' + totalScore + ' 点満点' +
        (meta.participant_count ? ' / 参加者 ' + meta.participant_count + ' 名' : '');
      $('contestDesc').textContent = c.description || '';

      renderProblems();

      var savedCode = getSavedReceipt(c.id);
      if (savedCode) {
        $('lookupReceipt').value = savedCode;
      }
      $('receiptBox').hidden = true;

      if (!$('panelResults').hidden) loadResultsTab();
      if (!$('panelAdmin').hidden && state.adminAuthed) loadAdminSubmissions();
    });
  }

  function renderProblems() {
    var wrap = $('problemList');
    var isOpen = state.currentContest && state.currentContest.status === 'open';
    $('submitBar').hidden = !isOpen;

    if (!state.problems.length) {
      wrap.innerHTML = '<p style="color:var(--ink-2)">問題がまだ登録されていません。</p>';
      return;
    }

    wrap.innerHTML = state.problems.map(function (p) {
      return (
        '<article class="problem-card" data-pid="' + esc(p.id) + '">' +
          '<div class="problem-head">' +
            '<div class="problem-title-group">' +
              '<span class="problem-code">' + esc(p.code) + '</span>' +
              (p.title ? '<h2 class="problem-title">' + esc(p.title) + '</h2>' : '') +
            '</div>' +
            '<span class="problem-points">' + esc(p.max_score) + ' 点満点</span>' +
          '</div>' +
          '<div class="problem-statement">' + formatStatementHtml(p.statement) + '</div>' +
          (p.answer_hint ? '<div class="problem-hint">解答形式の目安: ' + esc(p.answer_hint) + '</div>' : '') +
          (isOpen ? (
            '<div class="answer-box">' +
              '<label for="ans_' + esc(p.id) + '">' + esc(p.code) + ' の解答（LaTeX 数式 $...$ 対応）</label>' +
              '<textarea id="ans_' + esc(p.id) + '" class="c-textarea" data-ans-pid="' + esc(p.id) + '" placeholder="ここに途中の計算過程や答えを入力してください..."></textarea>' +
              '<div class="answer-preview" id="prev_' + esc(p.id) + '" hidden><div class="answer-preview-label">数式プレビュー</div><div class="prev-body"></div></div>' +
              '<div class="answer-tools">' +
                '<label class="c-btn c-btn-sec c-btn-sm" style="margin:0;cursor:pointer">手書き写真を添付' +
                  '<input type="file" accept="image/*" data-img-pid="' + esc(p.id) + '" hidden>' +
                '</label>' +
                '<button type="button" class="c-btn c-btn-sec c-btn-sm" data-clear-img="' + esc(p.id) + '" hidden>画像を削除</button>' +
              '</div>' +
              '<img id="imgPrev_' + esc(p.id) + '" class="answer-img-preview" alt="添付画像プレビュー" hidden>' +
            '</div>'
          ) : '<p style="font-size:14px;color:var(--ink-2)">この大会の解答受付は終了しています。</p>') +
        '</article>'
      );
    }).join('');

    renderMath(wrap);

    // 入力イベントをバインド
    wrap.querySelectorAll('textarea[data-ans-pid]').forEach(function (ta) {
      ta.addEventListener('input', function () {
        var pid = ta.getAttribute('data-ans-pid');
        if (!state.drafts[pid]) state.drafts[pid] = { text: '', image: '' };
        state.drafts[pid].text = ta.value;
        var prev = $('prev_' + pid);
        if (prev) {
          if (ta.value.indexOf('$') >= 0 || ta.value.indexOf('\\(') >= 0) {
            prev.hidden = false;
            var body = prev.querySelector('.prev-body');
            body.innerHTML = formatStatementHtml(ta.value);
            renderMath(body);
          } else {
            prev.hidden = true;
          }
        }
      });
    });

    wrap.querySelectorAll('input[data-img-pid]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var pid = inp.getAttribute('data-img-pid');
        var file = inp.files && inp.files[0];
        if (!file) return;
        compressImage(file).then(function (dataUrl) {
          if (!state.drafts[pid]) state.drafts[pid] = { text: '', image: '' };
          state.drafts[pid].image = dataUrl;
          var img = $('imgPrev_' + pid);
          img.src = dataUrl;
          img.hidden = false;
          var clr = wrap.querySelector('[data-clear-img="' + pid + '"]');
          if (clr) clr.hidden = false;
          toast('画像を添付しました');
        }).catch(function (err) {
          toast(err.message);
        });
      });
    });

    wrap.querySelectorAll('button[data-clear-img]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = btn.getAttribute('data-clear-img');
        if (state.drafts[pid]) state.drafts[pid].image = '';
        var img = $('imgPrev_' + pid);
        if (img) { img.src = ''; img.hidden = true; }
        btn.hidden = true;
      });
    });
  }

  /* =========================================================
     解答提出（名前入力必須）
     ========================================================= */
  function submitAllAnswers() {
    var nameInput = $('participantName');
    var nameErr = $('nameError');
    var name = String(nameInput.value || '').trim();
    if (!name) {
      nameInput.classList.add('is-error');
      nameErr.textContent = '名前を入力してください（必須）';
      nameErr.hidden = false;
      nameInput.focus();
      toast('名前を入力してください');
      return;
    }
    nameInput.classList.remove('is-error');
    nameErr.hidden = true;
    localStorage.setItem(LS_NAME, name);

    var answers = [];
    state.problems.forEach(function (p) {
      var d = state.drafts[p.id] || {};
      var ta = $('ans_' + p.id);
      var txt = ta ? ta.value.trim() : (d.text || '').trim();
      var img = d.image || '';
      if (txt || img) {
        answers.push({ problem_id: p.id, answer_text: txt, image_data: img });
      }
    });

    if (!answers.length) {
      toast('解答を 1 問以上入力してください');
      return;
    }

    var btn = $('btnSubmitAll');
    btn.disabled = true;
    btn.textContent = '送信中...';

    api('POST', '/api/contests/' + encodeURIComponent(state.currentContestId) + '/submit', {
      participant_name: name,
      receipt_code: getSavedReceipt(state.currentContestId),
      answers: answers
    }).then(function (res) {
      saveReceipt(state.currentContestId, res.receipt_code);
      $('lookupReceipt').value = res.receipt_code;
      var box = $('receiptBox');
      box.innerHTML =
        '<p style="font-weight:700;color:#1b5e20;margin-bottom:6px">解答を受け付けました（' + esc(res.saved_count) + ' 問）</p>' +
        '<p style="font-size:14px;margin-bottom:8px">参加者名: <strong>' + esc(res.participant_name) + '</strong> ／ 提出時刻: ' + formatDate(res.submitted_at) + '</p>' +
        '<div><span class="receipt-code">' + esc(res.receipt_code) + '</span>' +
        '<button type="button" class="c-btn c-btn-sec c-btn-sm" id="btnCopyReceipt">受付コードをコピー</button></div>' +
        '<p class="field-hint">後日「採点結果を確認」タブから、この受付コードで得点と講評を確認できます（このブラウザにも自動保存されました）。</p>';
      box.hidden = false;
      $('btnCopyReceipt').onclick = function () {
        navigator.clipboard && navigator.clipboard.writeText(res.receipt_code);
        toast('受付コードをコピーしました');
      };
      toast('解答を送信しました');
      loadContests(state.currentContestId);
    }).catch(function (err) {
      toast(err.message);
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = '解答を送信する';
    });
  }

  /* =========================================================
     採点結果確認タブ
     ========================================================= */
  function loadResultsTab() {
    if (!state.currentContestId) return;
    var receipt = String($('lookupReceipt').value || '').trim().toUpperCase();
    var q = receipt ? '?receipt=' + encodeURIComponent(receipt) : '';

    api('GET', '/api/contests/' + encodeURIComponent(state.currentContestId) + '/my-submissions' + q)
      .then(function (data) {
        renderMyResults(data.submissions || []);
      })
      .catch(function (err) { toast(err.message); });

    api('GET', '/api/contests/' + encodeURIComponent(state.currentContestId) + '/results')
      .then(function (data) {
        renderPublicRanking(data);
      })
      .catch(function () {});
  }

  function renderMyResults(subs) {
    var area = $('myResultsArea');
    if (!subs.length) {
      area.innerHTML = '<p style="color:var(--ink-2);font-size:15px">該当する提出解答が見つかりません。解答を提出したときの受付コードを入力してください。</p>';
      return;
    }

    var totalScore = 0, totalMax = 0, gradedCnt = 0;
    subs.forEach(function (s) {
      totalMax += Number(s.max_score || 0);
      if (s.status === 'graded' && s.score != null) {
        totalScore += Number(s.score);
        gradedCnt++;
      }
    });

    var html =
      '<div class="result-summary">' +
        '<div class="stat-card"><div class="stat-label">参加者名</div><div class="stat-val" style="font-size:18px">' + esc(subs[0].participant_name) + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">受付コード</div><div class="stat-val" style="font-size:18px;font-family:monospace">' + esc(subs[0].receipt_code) + '</div></div>' +
        '<div class="stat-card"><div class="stat-label">採点状況</div><div class="stat-val">' + gradedCnt + ' / ' + subs.length + ' 問</div></div>' +
        '<div class="stat-card"><div class="stat-label">合計得点</div><div class="stat-val">' + (gradedCnt ? totalScore + ' / ' + totalMax + ' 点' : '採点待ち') + '</div></div>' +
      '</div>';

    html += subs.map(function (s) {
      var graded = s.status === 'graded';
      return (
        '<div class="sub-card">' +
          '<div class="sub-card-head">' +
            '<div><strong>' + esc(s.problem_code) + '</strong> ' + esc(s.problem_title) + '</div>' +
            '<div>' +
              (graded
                ? '<span class="badge badge-graded">' + esc(s.score) + ' / ' + esc(s.max_score) + ' 点</span>'
                : '<span class="badge badge-pending">採点待ち</span>') +
            '</div>' +
          '</div>' +
          '<div class="sub-answer-body">' + (s.answer_text ? formatStatementHtml(s.answer_text) : '<span style="color:var(--ink-3)">（画像のみ提出）</span>') + '</div>' +
          (s.image_data ? '<img src="' + esc(s.image_data) + '" class="answer-img-preview" alt="提出画像">' : '') +
          (graded && s.feedback ? '<div class="feedback-box"><strong>採点コメント:</strong><br>' + formatStatementHtml(s.feedback) + '</div>' : '') +
          '<p class="field-hint">提出: ' + formatDate(s.submitted_at) + (graded ? ' ／ 採点返却: ' + formatDate(s.graded_at) : '') + '</p>' +
        '</div>'
      );
    }).join('');

    area.innerHTML = html;
    renderMath(area);
  }

  function renderPublicRanking(data) {
    var wrap = $('publicRankingArea');
    if (!data || !data.published) {
      wrap.innerHTML = '<h2 style="font-size:20px;margin-bottom:8px">全体結果</h2><p style="color:var(--ink-2);font-size:15px">採点完了後に全体結果（得点一覧）が公開されます。</p>';
      return;
    }
    var ps = data.problems || [];
    var rows = data.rankings || [];
    if (!rows.length) {
      wrap.innerHTML = '<h2 style="font-size:20px;margin-bottom:8px">全体結果</h2><p style="color:var(--ink-2)">まだ提出がありません。</p>';
      return;
    }
    var ths = '<th>順位</th><th>名前</th>' + ps.map(function (p) { return '<th>' + esc(p.code) + '<br><small>(' + esc(p.max_score) + ')</small></th>'; }).join('') + '<th>合計</th>';
    var trs = rows.map(function (r, idx) {
      return '<tr><td>' + (idx + 1) + '</td><td><strong>' + esc(r.participant_name) + '</strong></td>' +
        ps.map(function (p) {
          var v = r.scores[p.id];
          return '<td>' + (v != null ? esc(v) : '—') + '</td>';
        }).join('') +
        '<td><strong>' + esc(r.total) + '</strong></td></tr>';
    }).join('');
    wrap.innerHTML =
      '<h2 style="font-size:20px;margin-bottom:8px">全体結果（順位表）</h2>' +
      '<div class="score-table-wrap"><table class="score-table"><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div>';
  }

  /* =========================================================
     管理者画面：ログイン・全員の解答閲覧・採点・大会編集
     ========================================================= */
  function adminLogin() {
    var pw = String($('adminPasswordInput').value || '').trim();
    var errEl = $('adminLoginErr');
    if (!pw) {
      errEl.textContent = 'パスワードを入力してください';
      errEl.hidden = false;
      return;
    }
    state.adminKey = pw;
    api('POST', '/api/admin/verify', {}).then(function () {
      state.adminAuthed = true;
      errEl.hidden = true;
      $('adminLoginBox').hidden = true;
      $('adminDashboard').hidden = false;
      toast('管理者としてログインしました');
      return loadContests(state.currentContestId);
    }).then(function () {
      showAdminSubView('subs');
      loadAdminSubmissions();
    }).catch(function (err) {
      state.adminKey = '';
      state.adminAuthed = false;
      errEl.textContent = err.message;
      errEl.hidden = false;
    });
  }

  function showAdminSubView(mode) {
    $('adminSubsView').hidden = mode !== 'subs';
    $('adminEditorView').hidden = mode !== 'editor';
  }

  function loadAdminSubmissions() {
    if (!state.adminAuthed || !state.currentContestId) return;
    api('GET', '/api/admin/contests/' + encodeURIComponent(state.currentContestId) + '/submissions')
      .then(function (data) {
        state.adminSubmissions = data.submissions || [];
        // 問題フィルタを更新
        var sel = $('adminFilterProblem');
        var cur = sel.value || 'all';
        sel.innerHTML = '<option value="all">すべての問題</option>' +
          state.problems.map(function (p) {
            return '<option value="' + esc(p.id) + '">' + esc(p.code) + ' ' + esc(p.title) + '</option>';
          }).join('');
        sel.value = cur;
        renderAdminSubmissions();
      })
      .catch(function (err) { toast(err.message); });
  }

  function renderAdminSubmissions() {
    var subs = state.adminSubmissions || [];
    var fProb = $('adminFilterProblem').value;
    var fStat = $('adminFilterStatus').value;
    var viewMode = $('adminViewMode').value;

    var participants = new Set(subs.map(function (s) { return s.receipt_code; }));
    var pendingCnt = subs.filter(function (s) { return s.status === 'pending'; }).length;
    var gradedCnt = subs.filter(function (s) { return s.status === 'graded'; }).length;

    $('adminSubsSummary').innerHTML =
      '<div class="stat-card"><div class="stat-label">参加者数</div><div class="stat-val">' + participants.size + ' 名</div></div>' +
      '<div class="stat-card"><div class="stat-label">総提出解答数</div><div class="stat-val">' + subs.length + ' 件</div></div>' +
      '<div class="stat-card"><div class="stat-label">未採点</div><div class="stat-val" style="color:#b45309">' + pendingCnt + ' 件</div></div>' +
      '<div class="stat-card"><div class="stat-label">採点済み</div><div class="stat-val" style="color:#0055b3">' + gradedCnt + ' 件</div></div>';

    var filtered = subs.filter(function (s) {
      if (fProb !== 'all' && s.problem_id !== fProb) return false;
      if (fStat !== 'all' && s.status !== fStat) return false;
      return true;
    });

    var listEl = $('adminSubsList');
    if (!filtered.length) {
      listEl.innerHTML = '<p style="color:var(--ink-2);font-size:15px">該当する提出解答はまだありません。</p>';
      return;
    }

    function renderSubCard(s) {
      var graded = s.status === 'graded';
      return (
        '<div class="sub-card" data-sub-id="' + esc(s.id) + '">' +
          '<div class="sub-card-head">' +
            '<div>' +
              '<strong>' + esc(s.participant_name) + '</strong>' +
              ' <span style="font-size:12px;color:var(--ink-3);font-family:monospace">(' + esc(s.receipt_code) + ')</span>' +
              ' — <span class="problem-code">' + esc(s.problem_code) + '</span> ' + esc(s.problem_title) +
            '</div>' +
            '<div style="display:flex;gap:8px;align-items:center">' +
              '<span style="font-size:12px;color:var(--ink-3)">' + formatDate(s.submitted_at) + '</span>' +
              (graded
                ? '<span class="badge badge-graded">採点済: ' + esc(s.score) + ' / ' + esc(s.max_score) + '</span>'
                : '<span class="badge badge-pending">未採点</span>') +
            '</div>' +
          '</div>' +
          '<div class="sub-answer-body">' + (s.answer_text ? formatStatementHtml(s.answer_text) : '<span style="color:var(--ink-3)">（画像のみ提出）</span>') + '</div>' +
          (s.image_data ? '<img src="' + esc(s.image_data) + '" class="answer-img-preview" alt="提出画像" style="margin-bottom:14px">' : '') +
          '<div class="grade-form">' +
            '<div>' +
              '<label style="display:block;font-size:12px;color:var(--ink-2);margin-bottom:4px">得点（0〜' + esc(s.max_score) + '）</label>' +
              '<input type="number" min="0" max="' + esc(s.max_score) + '" class="c-input" data-grade-score="' + esc(s.id) + '" value="' + (s.score != null ? esc(s.score) : '') + '" placeholder="点">' +
            '</div>' +
            '<div>' +
              '<label style="display:block;font-size:12px;color:var(--ink-2);margin-bottom:4px">採点コメント（講評・返却メッセージ）</label>' +
              '<input type="text" class="c-input" data-grade-fb="' + esc(s.id) + '" value="' + esc(s.feedback || '') + '" placeholder="良かった点や減点理由など">' +
            '</div>' +
            '<div style="padding-top:20px">' +
              '<button type="button" class="c-btn c-btn-sm" data-save-grade="' + esc(s.id) + '">採点を保存</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (viewMode === 'byParticipant') {
      var groups = {};
      var order = [];
      filtered.forEach(function (s) {
        if (!groups[s.receipt_code]) {
          groups[s.receipt_code] = { name: s.participant_name, code: s.receipt_code, items: [], total: 0 };
          order.push(s.receipt_code);
        }
        groups[s.receipt_code].items.push(s);
        if (s.status === 'graded' && s.score != null) groups[s.receipt_code].total += Number(s.score);
      });
      listEl.innerHTML = order.map(function (rc) {
        var g = groups[rc];
        return (
          '<div style="margin-bottom:26px">' +
            '<h3 style="font-size:16px;margin-bottom:10px;padding-bottom:6px;border-bottom:1px solid var(--line)">' +
              esc(g.name) + ' <small style="color:var(--ink-3);font-family:monospace">(' + esc(g.code) + ')</small>' +
              ' — <span style="color:var(--btn)">現在合計 ' + g.total + ' 点</span>（' + g.items.length + ' 問提出）' +
            '</h3>' +
            g.items.map(renderSubCard).join('') +
          '</div>'
        );
      }).join('');
    } else {
      listEl.innerHTML = filtered.map(renderSubCard).join('');
    }

    renderMath(listEl);

    listEl.querySelectorAll('button[data-save-grade]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sid = btn.getAttribute('data-save-grade');
        var scoreEl = listEl.querySelector('[data-grade-score="' + sid + '"]');
        var fbEl = listEl.querySelector('[data-grade-fb="' + sid + '"]');
        var sc = scoreEl ? scoreEl.value : '';
        if (sc === '' || isNaN(Number(sc))) {
          toast('得点を入力してください');
          return;
        }
        btn.disabled = true;
        api('PATCH', '/api/admin/submissions/' + encodeURIComponent(sid) + '/grade', {
          score: Number(sc),
          feedback: fbEl ? fbEl.value : ''
        }).then(function () {
          toast('採点を保存しました');
          loadAdminSubmissions();
        }).catch(function (err) {
          toast(err.message);
        }).finally(function () {
          btn.disabled = false;
        });
      });
    });
  }

  function exportSubmissionsCsv() {
    var subs = state.adminSubmissions || [];
    if (!subs.length) { toast('出力する解答がありません'); return; }
    var q = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var lines = [['受付コード', '参加者名', '問題番号', '問題タイトル', '配点', '得点', '状態', '解答テキスト', '講評', '提出日時'].map(q).join(',')];
    subs.forEach(function (s) {
      lines.push([
        s.receipt_code, s.participant_name, s.problem_code, s.problem_title, s.max_score,
        s.score != null ? s.score : '', s.status === 'graded' ? '採点済' : '未採点',
        s.answer_text, s.feedback, formatDate(s.submitted_at)
      ].map(q).join(','));
    });
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.currentContest ? state.currentContest.title : 'aorxc') + '_submissions.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /* =========================================================
     管理者：大会・問題エディタ
     ========================================================= */
  function openContestEditor(isEdit) {
    showAdminSubView('editor');
    if (isEdit && state.currentContest) {
      state.editingContestId = state.currentContest.id;
      $('editorHeading').textContent = '大会を編集';
      $('edTitle').value = state.currentContest.title || '';
      $('edDesc').value = state.currentContest.description || '';
      $('edStatus').value = state.currentContest.status || 'open';
      $('btnDeleteContest').hidden = false;
      state.editorProblems = state.problems.map(function (p) { return Object.assign({}, p); });
    } else {
      state.editingContestId = null;
      $('editorHeading').textContent = '新しい大会を作成';
      $('edTitle').value = '';
      $('edDesc').value = '';
      $('edStatus').value = 'open';
      $('btnDeleteContest').hidden = true;
      state.editorProblems = [{ code: '第1問', title: '', max_score: 20, answer_hint: '', statement: '' }];
    }
    renderEditorProblems();
  }

  function renderEditorProblems() {
    var wrap = $('edProblemList');
    wrap.innerHTML = state.editorProblems.map(function (p, idx) {
      return (
        '<div class="problem-edit-item" data-eidx="' + idx + '">' +
          '<div class="problem-edit-grid">' +
            '<input type="text" class="c-input" data-ef="code" value="' + esc(p.code || ('第' + (idx + 1) + '問')) + '" placeholder="第1問">' +
            '<input type="text" class="c-input" data-ef="title" value="' + esc(p.title || '') + '" placeholder="問題タイトル（例: 2次関数）">' +
            '<input type="number" class="c-input" data-ef="max_score" min="1" max="1000" value="' + esc(p.max_score || 20) + '" placeholder="満点">' +
          '</div>' +
          '<textarea class="c-textarea" data-ef="statement" placeholder="問題文（$x^2 + 1$ などの LaTeX 数式が使えます）" style="margin-bottom:8px">' + esc(p.statement || '') + '</textarea>' +
          '<div style="display:flex;gap:10px;align-items:center">' +
            '<input type="text" class="c-input" data-ef="answer_hint" value="' + esc(p.answer_hint || '') + '" placeholder="解答形式の目安（任意）">' +
            '<button type="button" class="c-btn c-btn-danger c-btn-sm" data-del-p="' + idx + '">削除</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    wrap.querySelectorAll('.problem-edit-item').forEach(function (box) {
      var idx = Number(box.getAttribute('data-eidx'));
      box.querySelectorAll('[data-ef]').forEach(function (el) {
        el.addEventListener('input', function () {
          state.editorProblems[idx][el.getAttribute('data-ef')] = el.value;
        });
      });
    });
    wrap.querySelectorAll('[data-del-p]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-del-p'));
        if (state.editorProblems.length <= 1) { toast('問題は 1 問以上必要です'); return; }
        state.editorProblems.splice(idx, 1);
        renderEditorProblems();
      });
    });
  }

  function saveContestEditor() {
    var payload = {
      title: $('edTitle').value.trim(),
      description: $('edDesc').value.trim(),
      status: $('edStatus').value,
      problems: state.editorProblems
    };
    var req = state.editingContestId
      ? api('PATCH', '/api/admin/contests/' + encodeURIComponent(state.editingContestId), payload)
      : api('POST', '/api/admin/contests', payload);

    req.then(function (res) {
      toast('大会を保存しました');
      var nextId = state.editingContestId || (res && res.id);
      showAdminSubView('subs');
      return loadContests(nextId);
    }).then(function () {
      loadAdminSubmissions();
    }).catch(function (err) {
      toast(err.message);
    });
  }

  /* =========================================================
     初期化
     ========================================================= */
  document.addEventListener('DOMContentLoaded', function () {
    var override = (localStorage.getItem(LS_API) || '').trim().replace(/\/+$/, '');
    var configured = (CFG.contestApiUrl || '').trim().replace(/\/+$/, '');
    state.apiUrl = override || configured;
    state.isLocal = !state.apiUrl;

    renderBanner();

    // 保存済みの参加者名を復元
    var savedName = localStorage.getItem(LS_NAME);
    if (savedName) $('participantName').value = savedName;
    $('participantName').addEventListener('input', function () {
      $('participantName').classList.remove('is-error');
      $('nameError').hidden = true;
    });

    $('tabParticipate').onclick = function () { switchTab('participate'); };
    $('tabResults').onclick = function () { switchTab('results'); };
    $('tabAdmin').onclick = function () { switchTab('admin'); };
    $('contestSelect').onchange = function () {
      state.currentContestId = $('contestSelect').value;
      loadContestDetail(state.currentContestId);
    };
    $('btnSubmitAll').onclick = submitAllAnswers;
    $('btnLookup').onclick = loadResultsTab;
    $('btnAdminLogin').onclick = adminLogin;
    $('adminPasswordInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') adminLogin();
    });
    $('btnAdminLogout').onclick = function () {
      state.adminKey = '';
      state.adminAuthed = false;
      $('adminDashboard').hidden = true;
      $('adminLoginBox').hidden = false;
      $('adminPasswordInput').value = '';
      toast('ログアウトしました');
    };
    $('btnAdminViewSubs').onclick = function () { showAdminSubView('subs'); loadAdminSubmissions(); };
    $('btnAdminViewEdit').onclick = function () { openContestEditor(true); };
    $('btnAdminViewNew').onclick = function () { openContestEditor(false); };
    $('btnAddProblem').onclick = function () {
      state.editorProblems.push({ code: '第' + (state.editorProblems.length + 1) + '問', title: '', max_score: 20, answer_hint: '', statement: '' });
      renderEditorProblems();
    };
    $('btnSaveContest').onclick = saveContestEditor;
    $('btnDeleteContest').onclick = function () {
      if (!state.editingContestId) return;
      if (!confirm('この大会と提出済み解答をすべて削除しますか？')) return;
      api('DELETE', '/api/admin/contests/' + encodeURIComponent(state.editingContestId)).then(function () {
        toast('大会を削除しました');
        showAdminSubView('subs');
        return loadContests();
      }).catch(function (err) { toast(err.message); });
    };
    $('btnPublishResults').onclick = function () {
      if (!state.currentContestId) return;
      if (!confirm('この大会のステータスを「採点結果公開中」に変更し、全体結果を公開しますか？')) return;
      api('POST', '/api/admin/contests/' + encodeURIComponent(state.currentContestId) + '/publish-results', {}).then(function () {
        toast('採点結果を公開しました');
        return loadContests(state.currentContestId);
      }).catch(function (err) { toast(err.message); });
    };
    $('adminViewMode').onchange = renderAdminSubmissions;
    $('adminFilterProblem').onchange = renderAdminSubmissions;
    $('adminFilterStatus').onchange = renderAdminSubmissions;
    $('btnExportCsv').onclick = exportSubmissionsCsv;

    loadContests();
  });
})();
