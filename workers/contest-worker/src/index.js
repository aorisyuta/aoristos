import { DurableObject } from "cloudflare:workers";

const STORE_NAME = "__aoristos_contest_v1__";
const MAX_TITLE_LEN = 80;
const MAX_DESC_LEN = 1200;
const MAX_NAME_LEN = 40;
const MAX_STATEMENT_LEN = 20000;
const MAX_ANSWER_LEN = 12000;
const MAX_FEEDBACK_LEN = 4000;
const MAX_IMAGE_DATA_LEN = 380000; // ~280KB WebP/JPEG dataURL
const MAX_PROBLEMS_PER_CONTEST = 30;
const VALID_STATUSES = new Set(["draft", "open", "closed", "graded"]);

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "*")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let allowOrigin = "*";
  if (!allowed.includes("*")) {
    allowOrigin = allowed.includes(origin) ? origin : allowed[0] || "";
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key, X-Client-Token",
    Vary: "Origin",
  };
}

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function verifyAdminKey(request, env) {
  const secret = String(env.ADMIN_PASSWORD || "").trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: "サーバー側の ADMIN_PASSWORD が未設定です（npx wrangler secret put ADMIN_PASSWORD で設定してください）",
    };
  }
  const key = String(request.headers.get("X-Admin-Key") || "").trim();
  if (!key || !timingSafeEqual(key, secret)) {
    return { ok: false, status: 403, error: "管理者パスワードが一致しません" };
  }
  return { ok: true };
}

function isAdminHeaderValid(request, env) {
  const secret = String(env.ADMIN_PASSWORD || "").trim();
  const key = String(request.headers.get("X-Admin-Key") || "").trim();
  return Boolean(secret && key && timingSafeEqual(key, secret));
}

function makeId(prefix) {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}

function makeReceiptCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = "AOR-";
  for (let i = 0; i < 6; i++) code += chars[bytes[i] % chars.length];
  return code;
}

function cleanText(val, maxLen) {
  return String(val == null ? "" : val).trim().slice(0, maxLen);
}

function cleanImageData(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (s.length > MAX_IMAGE_DATA_LEN) return "";
  if (!/^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(s)) return "";
  return s;
}

function sanitizeProblems(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return { error: "問題を 1 問以上登録してください" };
  }
  if (rawList.length > MAX_PROBLEMS_PER_CONTEST) {
    return { error: `問題は最大 ${MAX_PROBLEMS_PER_CONTEST} 問までです` };
  }
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const p = rawList[i] || {};
    const code = cleanText(p.code || `第${i + 1}問`, 24) || `第${i + 1}問`;
    const title = cleanText(p.title || "", 80);
    const statement = cleanText(p.statement || "", MAX_STATEMENT_LEN);
    const hint = cleanText(p.answer_hint || "", 200);
    const maxScore = Math.max(1, Math.min(1000, Math.round(Number(p.max_score) || 10)));
    if (!statement) {
      return { error: `${code} の問題文を入力してください` };
    }
    out.push({
      id: cleanText(p.id || "", 48) || makeId("p"),
      sort_order: i + 1,
      code,
      title,
      statement,
      answer_hint: hint,
      max_score: maxScore,
    });
  }
  return { problems: out };
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    const stub = env.CONTEST_STORE.get(env.CONTEST_STORE.idFromName(STORE_NAME));
    const resp = await stub.fetch(request);
    const merged = new Headers(resp.headers);
    for (const [k, v] of Object.entries(headers)) merged.set(k, v);
    return new Response(resp.body, { status: resp.status, headers: merged });
  },
};

export class ContestStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.initSchema();
    this.seedInitialContest();
  }

  seedInitialContest() {
    const cnt = this.sql.exec(`SELECT COUNT(*) AS c FROM contests`).one();
    if (Number(cnt && cnt.c) > 0) return;
    const now = Date.now();
    const cid = "c_aorxc_math1";
    this.sql.exec(
      `INSERT INTO contests (id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?)`,
      cid,
      "AorXC 数学Ⅰ 試行大会",
      "Aoristos 主催の数学コンテスト「AorXC」の動作確認用セットです（範囲：数学Ⅰ）。名前を入力して解答を送信してください。提出された解答は運営側で採点し、得点と講評を返却します。",
      now,
      now
    );
    const seedProblems = [
      {
        id: "p_math1_1",
        order: 1,
        code: "第1問",
        title: "2次関数の最大・最小と場合分け",
        max_score: 20,
        hint: "a の値の範囲ごとに場合分けし、最大値・最小値とそれを与える x を記述してください。",
        statement:
          "定数 $a$ に対して、2次関数\n$f(x) = x^2 - 2ax + 3a + 1 \quad (0 \le x \le 2)$\nを考える。\n\n(1) 関数 $f(x)$ の最小値 $m(a)$ を $a$ を用いて表せ。\n(2) 最小値 $m(a)$ が最大となるような $a$ の値と、そのときの $m(a)$ の値を求めよ。"
      },
      {
        id: "p_math1_2",
        order: 2,
        code: "第2問",
        title: "三角比と三角形の計量",
        max_score: 20,
        hint: "余弦定理・正弦定理・角の二等分線の性質などを用い、途中の計算過程も書いてください。",
        statement:
          "$\triangle ABC$ において、$AB = 5,\; BC = 7,\; CA = 8$ とする。\n\n(1) $\cos A$ の値と $\triangle ABC$ の面積 $S$ を求めよ。\n(2) $\triangle ABC$ の外接円の半径 $R$ と内接円の半径 $r$ を求めよ。\n(3) $\angle A$ の二等分線と辺 $BC$ の交点を $D$ とするとき、線分 $AD$ の長さを求めよ。"
      },
      {
        id: "p_math1_3",
        order: 3,
        code: "第3問",
        title: "実数の対称式と不等式",
        max_score: 20,
        hint: "途中式や等号成立条件も含めて記述してください。",
        statement:
          "正の実数 $x, y$ が $x + y = 4$ を満たすとする。\n\n(1) $x^2 + y^2$ の最小値と、そのときの $x, y$ の値を求めよ。\n(2) $\dfrac{1}{x} + \dfrac{1}{y}$ の最小値を求めよ。\n(3) $x^3 + y^3 + 3xy$ の取り得る値の範囲を求めよ。"
      }
    ];
    for (const p of seedProblems) {
      this.sql.exec(
        `INSERT INTO problems (id, contest_id, sort_order, code, title, statement, answer_hint, max_score)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        p.id, cid, p.order, p.code, p.title, p.statement, p.hint, p.max_score
      );
    }
  }

  initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS contests (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS problems (
        id TEXT PRIMARY KEY,
        contest_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        code TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        statement TEXT NOT NULL,
        answer_hint TEXT NOT NULL DEFAULT '',
        max_score INTEGER NOT NULL DEFAULT 10
      );
      CREATE INDEX IF NOT EXISTS idx_problems_contest ON problems(contest_id, sort_order);

      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        contest_id TEXT NOT NULL,
        problem_id TEXT NOT NULL,
        participant_name TEXT NOT NULL,
        receipt_code TEXT NOT NULL,
        client_token TEXT NOT NULL DEFAULT '',
        answer_text TEXT NOT NULL DEFAULT '',
        image_data TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        score INTEGER,
        feedback TEXT NOT NULL DEFAULT '',
        submitted_at INTEGER NOT NULL,
        graded_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_sub_contest ON submissions(contest_id, submitted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sub_receipt ON submissions(contest_id, receipt_code);
      CREATE INDEX IF NOT EXISTS idx_sub_token ON submissions(contest_id, client_token);
    `);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    try {
      // Health check
      if (method === "GET" && (path === "/" || path === "/api/health")) {
        return jsonResp({ ok: true, service: "aoristos-contest" });
      }

      // Admin verify
      if (method === "POST" && path === "/api/admin/verify") {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        return jsonResp({ ok: true });
      }

      // List contests
      if (method === "GET" && path === "/api/contests") {
        const isAdmin = isAdminHeaderValid(request, this.env);
        const rows = isAdmin
          ? this.sql.exec(`SELECT * FROM contests ORDER BY created_at DESC`).toArray()
          : this.sql.exec(`SELECT * FROM contests WHERE status != 'draft' ORDER BY created_at DESC`).toArray();

        const contests = rows.map((c) => {
          const pStats = this.sql
            .exec(`SELECT COUNT(*) AS cnt, COALESCE(SUM(max_score), 0) AS total_score FROM problems WHERE contest_id = ?`, c.id)
            .one();
          const sStats = this.sql
            .exec(
              `SELECT COUNT(DISTINCT receipt_code) AS participants,
                      COUNT(*) AS submissions,
                      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count
               FROM submissions WHERE contest_id = ?`,
              c.id
            )
            .one();
          return {
            id: c.id,
            title: c.title,
            description: c.description,
            status: c.status,
            created_at: c.created_at,
            updated_at: c.updated_at,
            problem_count: Number(pStats.cnt || 0),
            total_max_score: Number(pStats.total_score || 0),
            participant_count: Number(sStats.participants || 0),
            submission_count: Number(sStats.submissions || 0),
            pending_count: Number(sStats.pending_count || 0),
          };
        });
        return jsonResp({ contests });
      }

      // Create contest (admin)
      if (method === "POST" && path === "/api/admin/contests") {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const body = await request.json().catch(() => null);
        if (!body) return jsonResp({ error: "不正な JSON です" }, 400);

        const title = cleanText(body.title, MAX_TITLE_LEN);
        if (!title) return jsonResp({ error: "大会タイトルを入力してください" }, 400);
        const description = cleanText(body.description, MAX_DESC_LEN);
        const status = VALID_STATUSES.has(body.status) ? body.status : "open";
        const parsed = sanitizeProblems(body.problems);
        if (parsed.error) return jsonResp({ error: parsed.error }, 400);

        const id = makeId("c");
        const now = Date.now();
        this.sql.exec(
          `INSERT INTO contests (id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          id,
          title,
          description,
          status,
          now,
          now
        );
        for (const p of parsed.problems) {
          this.sql.exec(
            `INSERT INTO problems (id, contest_id, sort_order, code, title, statement, answer_hint, max_score)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            p.id,
            id,
            p.sort_order,
            p.code,
            p.title,
            p.statement,
            p.answer_hint,
            p.max_score
          );
        }
        return jsonResp({ ok: true, id }, 201);
      }

      // Contest detail
      let m = path.match(/^\/api\/contests\/([^/]+)$/);
      if (method === "GET" && m) {
        const contestId = decodeURIComponent(m[1]);
        const contest = this.sql.exec(`SELECT * FROM contests WHERE id = ?`, contestId).toArray()[0];
        if (!contest) return jsonResp({ error: "大会が見つかりません" }, 404);
        if (contest.status === "draft" && !isAdminHeaderValid(request, this.env)) {
          return jsonResp({ error: "この大会はまだ公開されていません" }, 404);
        }
        const problems = this.sql
          .exec(`SELECT * FROM problems WHERE contest_id = ? ORDER BY sort_order ASC`, contestId)
          .toArray();
        return jsonResp({ contest, problems });
      }

      // Update contest (admin)
      m = path.match(/^\/api\/admin\/contests\/([^/]+)$/);
      if (method === "PATCH" && m) {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const contestId = decodeURIComponent(m[1]);
        const existing = this.sql.exec(`SELECT * FROM contests WHERE id = ?`, contestId).toArray()[0];
        if (!existing) return jsonResp({ error: "大会が見つかりません" }, 404);

        const body = await request.json().catch(() => null);
        if (!body) return jsonResp({ error: "不正な JSON です" }, 400);

        const title = body.title != null ? cleanText(body.title, MAX_TITLE_LEN) : existing.title;
        if (!title) return jsonResp({ error: "大会タイトルを入力してください" }, 400);
        const description = body.description != null ? cleanText(body.description, MAX_DESC_LEN) : existing.description;
        const status = body.status != null && VALID_STATUSES.has(body.status) ? body.status : existing.status;

        if (Array.isArray(body.problems)) {
          const parsed = sanitizeProblems(body.problems);
          if (parsed.error) return jsonResp({ error: parsed.error }, 400);
          this.sql.exec(`DELETE FROM problems WHERE contest_id = ?`, contestId);
          for (const p of parsed.problems) {
            this.sql.exec(
              `INSERT INTO problems (id, contest_id, sort_order, code, title, statement, answer_hint, max_score)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              p.id,
              contestId,
              p.sort_order,
              p.code,
              p.title,
              p.statement,
              p.answer_hint,
              p.max_score
            );
          }
        }

        this.sql.exec(
          `UPDATE contests SET title = ?, description = ?, status = ?, updated_at = ? WHERE id = ?`,
          title,
          description,
          status,
          Date.now(),
          contestId
        );
        return jsonResp({ ok: true });
      }

      // Delete contest (admin)
      if (method === "DELETE" && m) {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const contestId = decodeURIComponent(m[1]);
        this.sql.exec(`DELETE FROM submissions WHERE contest_id = ?`, contestId);
        this.sql.exec(`DELETE FROM problems WHERE contest_id = ?`, contestId);
        this.sql.exec(`DELETE FROM contests WHERE id = ?`, contestId);
        return jsonResp({ ok: true });
      }

      // Submit answers (participant - NAME REQUIRED)
      m = path.match(/^\/api\/contests\/([^/]+)\/submit$/);
      if (method === "POST" && m) {
        const contestId = decodeURIComponent(m[1]);
        const contest = this.sql.exec(`SELECT * FROM contests WHERE id = ?`, contestId).toArray()[0];
        if (!contest) return jsonResp({ error: "大会が見つかりません" }, 404);
        if (contest.status !== "open") {
          return jsonResp({ error: "この大会は現在、解答を受け付けていません" }, 400);
        }

        const body = await request.json().catch(() => null);
        if (!body) return jsonResp({ error: "不正な JSON です" }, 400);

        const participantName = cleanText(body.participant_name, MAX_NAME_LEN);
        if (!participantName) {
          return jsonResp({ error: "名前を入力してください（必須）" }, 400);
        }

        const answers = Array.isArray(body.answers) ? body.answers : [];
        if (answers.length === 0) {
          return jsonResp({ error: "解答を 1 問以上入力してください" }, 400);
        }

        const validProblemIds = new Set(
          this.sql.exec(`SELECT id FROM problems WHERE contest_id = ?`, contestId).toArray().map((r) => r.id)
        );
        const clientToken = cleanText(request.headers.get("X-Client-Token") || body.client_token || "", 64);

        // Reuse existing receipt_code if the same participant updates an open submission
        let receiptCode = cleanText(body.receipt_code || "", 20).toUpperCase();
        if (receiptCode) {
          const match = this.sql
            .exec(
              `SELECT receipt_code, client_token FROM submissions WHERE contest_id = ? AND receipt_code = ? LIMIT 1`,
              contestId,
              receiptCode
            )
            .toArray()[0];
          if (!match || (match.client_token && clientToken && match.client_token !== clientToken)) {
            receiptCode = makeReceiptCode();
          }
        } else {
          receiptCode = makeReceiptCode();
        }

        const now = Date.now();
        let savedCount = 0;

        for (const item of answers) {
          const problemId = cleanText(item && item.problem_id, 48);
          if (!validProblemIds.has(problemId)) continue;
          const answerText = cleanText(item.answer_text, MAX_ANSWER_LEN);
          const imageData = cleanImageData(item.image_data);
          if (!answerText && !imageData) continue;

          const existing = this.sql
            .exec(
              `SELECT id, status FROM submissions WHERE contest_id = ? AND problem_id = ? AND receipt_code = ? LIMIT 1`,
              contestId,
              problemId,
              receiptCode
            )
            .toArray()[0];

          if (existing) {
            // Update answer before grading (reset to pending if edited while open)
            this.sql.exec(
              `UPDATE submissions
               SET participant_name = ?, answer_text = ?, image_data = ?, status = 'pending', score = NULL, feedback = '', submitted_at = ?, graded_at = NULL
               WHERE id = ?`,
              participantName,
              answerText,
              imageData,
              now,
              existing.id
            );
          } else {
            this.sql.exec(
              `INSERT INTO submissions
               (id, contest_id, problem_id, participant_name, receipt_code, client_token, answer_text, image_data, status, score, feedback, submitted_at, graded_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '', ?, NULL)`,
              makeId("s"),
              contestId,
              problemId,
              participantName,
              receiptCode,
              clientToken,
              answerText,
              imageData,
              now
            );
          }
          savedCount++;
        }

        if (savedCount === 0) {
          return jsonResp({ error: "有効な解答がありません（テキストまたは画像を入力してください）" }, 400);
        }

        return jsonResp({
          ok: true,
          receipt_code: receiptCode,
          participant_name: participantName,
          saved_count: savedCount,
          submitted_at: now,
        });
      }

      // Participant checks own submissions & returned grading results
      m = path.match(/^\/api\/contests\/([^/]+)\/my-submissions$/);
      if (method === "GET" && m) {
        const contestId = decodeURIComponent(m[1]);
        const receipt = cleanText(url.searchParams.get("receipt") || "", 20).toUpperCase();
        const clientToken = cleanText(request.headers.get("X-Client-Token") || "", 64);

        if (!receipt && !clientToken) {
          return jsonResp({ submissions: [] });
        }

        const rows = receipt
          ? this.sql
              .exec(
                `SELECT s.*, p.code AS problem_code, p.title AS problem_title, p.max_score, p.sort_order
                 FROM submissions s
                 JOIN problems p ON p.id = s.problem_id
                 WHERE s.contest_id = ? AND s.receipt_code = ?
                 ORDER BY p.sort_order ASC`,
                contestId,
                receipt
              )
              .toArray()
          : this.sql
              .exec(
                `SELECT s.*, p.code AS problem_code, p.title AS problem_title, p.max_score, p.sort_order
                 FROM submissions s
                 JOIN problems p ON p.id = s.problem_id
                 WHERE s.contest_id = ? AND s.client_token = ?
                 ORDER BY s.submitted_at DESC, p.sort_order ASC`,
                contestId,
                clientToken
              )
              .toArray();

        return jsonResp({
          submissions: rows.map((r) => ({
            id: r.id,
            problem_id: r.problem_id,
            problem_code: r.problem_code,
            problem_title: r.problem_title,
            max_score: r.max_score,
            participant_name: r.participant_name,
            receipt_code: r.receipt_code,
            answer_text: r.answer_text,
            image_data: r.image_data,
            status: r.status,
            score: r.score,
            feedback: r.feedback,
            submitted_at: r.submitted_at,
            graded_at: r.graded_at,
          })),
        });
      }

      // Public scoreboard / results when contest is graded
      m = path.match(/^\/api\/contests\/([^/]+)\/results$/);
      if (method === "GET" && m) {
        const contestId = decodeURIComponent(m[1]);
        const contest = this.sql.exec(`SELECT * FROM contests WHERE id = ?`, contestId).toArray()[0];
        if (!contest) return jsonResp({ error: "大会が見つかりません" }, 404);
        if (contest.status !== "graded" && !isAdminHeaderValid(request, this.env)) {
          return jsonResp({ contest_status: contest.status, published: false, rankings: [] });
        }
        const problems = this.sql
          .exec(`SELECT id, code, title, max_score, sort_order FROM problems WHERE contest_id = ? ORDER BY sort_order ASC`, contestId)
          .toArray();
        const subs = this.sql
          .exec(
            `SELECT receipt_code, participant_name, problem_id, status, score, submitted_at
             FROM submissions WHERE contest_id = ?`,
            contestId
          )
          .toArray();

        const byUser = new Map();
        for (const s of subs) {
          if (!byUser.has(s.receipt_code)) {
            byUser.set(s.receipt_code, {
              participant_name: s.participant_name,
              scores: {},
              total: 0,
              graded_count: 0,
              submitted_count: 0,
              last_submitted_at: s.submitted_at,
            });
          }
          const u = byUser.get(s.receipt_code);
          u.submitted_count++;
          u.last_submitted_at = Math.max(u.last_submitted_at, s.submitted_at);
          if (s.status === "graded" && s.score != null) {
            u.scores[s.problem_id] = Number(s.score);
            u.total += Number(s.score);
            u.graded_count++;
          }
        }
        const rankings = [...byUser.values()].sort(
          (a, b) => b.total - a.total || a.last_submitted_at - b.last_submitted_at
        );
        return jsonResp({ contest_status: contest.status, published: true, problems, rankings });
      }

      // Admin: list all submissions for a contest
      m = path.match(/^\/api\/admin\/contests\/([^/]+)\/submissions$/);
      if (method === "GET" && m) {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const contestId = decodeURIComponent(m[1]);
        const rows = this.sql
          .exec(
            `SELECT s.*, p.code AS problem_code, p.title AS problem_title, p.max_score, p.sort_order
             FROM submissions s
             JOIN problems p ON p.id = s.problem_id
             WHERE s.contest_id = ?
             ORDER BY p.sort_order ASC, s.submitted_at ASC`,
            contestId
          )
          .toArray();
        return jsonResp({ submissions: rows });
      }

      // Admin: grade a submission
      m = path.match(/^\/api\/admin\/submissions\/([^/]+)\/grade$/);
      if (method === "PATCH" && m) {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const subId = decodeURIComponent(m[1]);
        const sub = this.sql
          .exec(
            `SELECT s.id, p.max_score FROM submissions s JOIN problems p ON p.id = s.problem_id WHERE s.id = ?`,
            subId
          )
          .toArray()[0];
        if (!sub) return jsonResp({ error: "解答が見つかりません" }, 404);

        const body = await request.json().catch(() => null);
        if (!body) return jsonResp({ error: "不正な JSON です" }, 400);

        const rawScore = Number(body.score);
        if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > sub.max_score) {
          return jsonResp({ error: `得点は 0 〜 ${sub.max_score} の範囲で入力してください` }, 400);
        }
        const score = Math.round(rawScore);
        const feedback = cleanText(body.feedback || "", MAX_FEEDBACK_LEN);
        const now = Date.now();

        this.sql.exec(
          `UPDATE submissions SET status = 'graded', score = ?, feedback = ?, graded_at = ? WHERE id = ?`,
          score,
          feedback,
          now,
          subId
        );
        return jsonResp({ ok: true, id: subId, score, feedback, graded_at: now });
      }

      // Admin: publish results
      m = path.match(/^\/api\/admin\/contests\/([^/]+)\/publish-results$/);
      if (method === "POST" && m) {
        const auth = verifyAdminKey(request, this.env);
        if (!auth.ok) return jsonResp({ error: auth.error }, auth.status);
        const contestId = decodeURIComponent(m[1]);
        this.sql.exec(`UPDATE contests SET status = 'graded', updated_at = ? WHERE id = ?`, Date.now(), contestId);
        return jsonResp({ ok: true });
      }

      return jsonResp({ error: "Not Found" }, 404);
    } catch (err) {
      return jsonResp({ error: "サーバーエラー: " + (err && err.message ? err.message : String(err)) }, 500);
    }
  }
}
