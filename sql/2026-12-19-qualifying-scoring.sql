-- ==========================================================================
-- CSDC 分站排位赛人工打分系统（增量迁移脚本 · 仅新增 3 张表）
-- 日期：2026-12-19
-- 原则：
--   1. 不修改、不拆分任何现有线上表（profiles / events / registrations / drivers 等保持原样）。
--   2. 3 张新表全部启用 RLS，不开放任何直接 SELECT / INSERT / UPDATE / DELETE 策略，
--      所有访问均通过 SECURITY DEFINER RPC 完成并固定 search_path。
--   3. 人工打分：裁判人工输入 → 服务端校验并算平均分 → 管理员/裁判长人工核对后确认发布。
--   4. 本脚本幂等可重复执行；执行前请确认已在目标库部署基础表与 public.is_csdc_admin()。
-- ==========================================================================

BEGIN;

-- --------------------------------------------------------------------------
-- 1. 新增表结构（仅 3 张）
-- --------------------------------------------------------------------------

-- 1.1 分站排位赛配置、授权裁判与状态
CREATE TABLE IF NOT EXISTS public.qualifying_sessions (
  event_id                 uuid PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  status                   text NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft', 'open', 'locked', 'published')),
  run_count                smallint NOT NULL DEFAULT 2
                           CHECK (run_count BETWEEN 1 AND 4),
  scoring_mode             text NOT NULL DEFAULT 'breakdown'
                           CHECK (scoring_mode IN ('breakdown', 'total_only')),
  criteria_schema          jsonb NOT NULL DEFAULT '[
                             {"key":"line","label":"走线 Line","max":35},
                             {"key":"angle","label":"角度 Angle","max":35},
                             {"key":"style","label":"风格 Style","max":30}
                           ]'::jsonb
                           CHECK (jsonb_typeof(criteria_schema) = 'array'),
  blind_judging            boolean NOT NULL DEFAULT true,
  require_vehicle_approved boolean NOT NULL DEFAULT true,
  cut_size                 smallint NOT NULL DEFAULT 16
                           CHECK (cut_size BETWEEN 2 AND 128),
  judge_user_ids           uuid[] NOT NULL DEFAULT '{}'::uuid[],
  chief_judge_id           uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_version        integer NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  published_at             timestamptz NULL,
  published_by             uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- 1.2 排位发车名单与最终发布成绩快照（未发布前仅后台/裁判 RPC 可见）
CREATE TABLE IF NOT EXISTS public.qualifying_entries (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id                 uuid NOT NULL REFERENCES public.qualifying_sessions(event_id) ON DELETE CASCADE,
  user_id                  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  run_order                integer NOT NULL CHECK (run_order >= 1),
  entry_status             text NOT NULL DEFAULT 'active'
                           CHECK (entry_status IN ('active', 'dns', 'dsq', 'withdrawn')),
  driver_number_snapshot   text NULL,
  car_model_snapshot       text NULL,
  manual_tiebreak_order    integer NULL,
  published_rank           integer NULL CHECK (published_rank IS NULL OR published_rank >= 1),
  published_best_score     numeric(5,2) NULL CHECK (published_best_score IS NULL OR published_best_score BETWEEN 0 AND 100),
  published_second_score   numeric(5,2) NULL CHECK (published_second_score IS NULL OR published_second_score BETWEEN 0 AND 100),
  published_run_summaries  jsonb NULL,
  qualified_for_tandem     boolean NULL,
  qualifying_points        numeric(6,2) NULL,
  published_at             timestamptz NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_qualifying_entries_event_order
  ON public.qualifying_entries (event_id, run_order);

CREATE INDEX IF NOT EXISTS idx_qualifying_entries_event_rank
  ON public.qualifying_entries (event_id, published_rank);

-- 1.3 裁判原始打分记录（多人并发提交互不覆盖）
CREATE TABLE IF NOT EXISTS public.qualifying_judge_scores (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES public.qualifying_sessions(event_id) ON DELETE CASCADE,
  entry_id        uuid NOT NULL REFERENCES public.qualifying_entries(id) ON DELETE CASCADE,
  run_number      smallint NOT NULL CHECK (run_number BETWEEN 1 AND 4),
  judge_user_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  criteria_scores jsonb NOT NULL DEFAULT '{}'::jsonb
                  CHECK (jsonb_typeof(criteria_scores) = 'object'),
  total_score     numeric(5,2) NOT NULL CHECK (total_score BETWEEN 0 AND 100),
  run_flag        text NOT NULL DEFAULT 'normal'
                  CHECK (run_flag IN ('normal', 'zero_spin', 'zero_offtrack', 'zero_incomplete', 'dns')),
  comment         text NULL CHECK (comment IS NULL OR char_length(comment) <= 500),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_id, run_number, judge_user_id)
);

CREATE INDEX IF NOT EXISTS idx_qualifying_scores_event_entry_run
  ON public.qualifying_judge_scores (event_id, entry_id, run_number);

CREATE INDEX IF NOT EXISTS idx_qualifying_scores_judge
  ON public.qualifying_judge_scores (judge_user_id, event_id);

-- --------------------------------------------------------------------------
-- 2. 启用 RLS（默认完全拒绝表级直连读写）
-- --------------------------------------------------------------------------
ALTER TABLE public.qualifying_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qualifying_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qualifying_judge_scores ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.qualifying_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.qualifying_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.qualifying_judge_scores FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 3. 内部辅助函数（审计日志兼容封装 + 裁判权限校验）
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._qualifying_write_audit_log(
  p_action         text,
  p_event_id       uuid,
  p_target_user_id uuid,
  p_details        jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF to_regclass('public.admin_logs') IS NOT NULL THEN
    BEGIN
      INSERT INTO public.admin_logs (admin_id, action, target_user_id, target_event_id, details)
      VALUES (auth.uid(), p_action, p_target_user_id, p_event_id, COALESCE(p_details, '{}'::jsonb));
    EXCEPTION WHEN OTHERS THEN
      -- 兼容不同环境的日志表字段差异，确保审计写入异常不阻断主流程
      NULL;
    END;
  ELSIF to_regclass('public.operation_logs') IS NOT NULL THEN
    BEGIN
      INSERT INTO public.operation_logs (admin_id, action, target_event_id, target_user_id, details)
      VALUES (auth.uid(), p_action, p_event_id, p_target_user_id, COALESCE(p_details, '{}'::jsonb));
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._qualifying_write_audit_log(text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_event_judge(p_event_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.qualifying_sessions s
      JOIN public.profiles p ON p.id = auth.uid()
      WHERE s.event_id = p_event_id
        AND p.account_status = 'approved'
        AND auth.uid() = ANY(s.judge_user_ids)
    );
$$;

REVOKE ALL ON FUNCTION public.is_event_judge(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_event_judge(uuid) TO authenticated;

-- --------------------------------------------------------------------------
-- 4. 内部辅助函数：校验分项 schema 合法性
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._qualifying_validate_schema(p_schema jsonb)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item jsonb;
  v_sum  numeric := 0;
  v_keys text[] := '{}'::text[];
  v_key  text;
  v_max  numeric;
BEGIN
  IF p_schema IS NULL OR jsonb_typeof(p_schema) <> 'array' OR jsonb_array_length(p_schema) = 0 THEN
    RAISE EXCEPTION 'criteria_schema must be a non-empty array';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_schema)
  LOOP
    v_key := trim(COALESCE(v_item->>'key', ''));
    IF v_key = '' OR v_key !~ '^[a-z][a-z0-9_]{0,29}$' THEN
      RAISE EXCEPTION 'Invalid criterion key: %', v_key;
    END IF;
    IF v_key = ANY(v_keys) THEN
      RAISE EXCEPTION 'Duplicate criterion key: %', v_key;
    END IF;
    v_keys := array_append(v_keys, v_key);

    v_max := (v_item->>'max')::numeric;
    IF v_max IS NULL OR v_max <= 0 OR v_max > 100 THEN
      RAISE EXCEPTION 'Invalid criterion max for %', v_key;
    END IF;
    v_sum := v_sum + v_max;
  END LOOP;

  IF v_sum > 100 THEN
    RAISE EXCEPTION 'Criteria max sum (%) cannot exceed 100', v_sum;
  END IF;
  RETURN v_sum;
END;
$$;

REVOKE ALL ON FUNCTION public._qualifying_validate_schema(jsonb) FROM PUBLIC, anon, authenticated;

-- --------------------------------------------------------------------------
-- 5. 裁判专用 RPC
-- --------------------------------------------------------------------------

-- 5.1 列出当前登录用户被指派为裁判的分站排位
CREATE OR REPLACE FUNCTION public.judge_list_my_sessions()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(row_data ORDER BY event_date DESC NULLS LAST, title ASC), '[]'::jsonb)
  FROM (
    SELECT
      e.event_date,
      e.title,
      jsonb_build_object(
        'event_id', s.event_id,
        'event_title', e.title,
        'track_name', e.track_name,
        'event_date', e.event_date,
        'status', s.status,
        'run_count', s.run_count,
        'scoring_mode', s.scoring_mode,
        'criteria_schema', s.criteria_schema,
        'blind_judging', s.blind_judging,
        'cut_size', s.cut_size,
        'is_chief', (s.chief_judge_id = auth.uid()),
        'judge_count', COALESCE(array_length(s.judge_user_ids, 1), 0),
        'total_entries', (
          SELECT count(*) FROM public.qualifying_entries qe
          WHERE qe.event_id = s.event_id AND qe.entry_status = 'active'
        ),
        'my_submitted_count', (
          SELECT count(*) FROM public.qualifying_judge_scores qs
          JOIN public.qualifying_entries qe ON qe.id = qs.entry_id
          WHERE qs.event_id = s.event_id
            AND qs.judge_user_id = auth.uid()
            AND qe.entry_status = 'active'
        )
      ) AS row_data
    FROM public.qualifying_sessions s
    JOIN public.events e ON e.id = s.event_id
    JOIN public.profiles p ON p.id = auth.uid()
    WHERE p.account_status = 'approved'
      AND auth.uid() = ANY(s.judge_user_ids)
  ) t;
$$;

REVOKE ALL ON FUNCTION public.judge_list_my_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.judge_list_my_sessions() TO authenticated;

-- 5.2 获取裁判打分工作台数据（服务端强制执行盲打过滤）
CREATE OR REPLACE FUNCTION public.judge_get_session_sheet(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session public.qualifying_sessions%ROWTYPE;
  v_event   record;
  v_judges  jsonb;
  v_entries jsonb;
  v_scores  jsonb;
BEGIN
  IF NOT (public.is_event_judge(p_event_id) OR public.is_csdc_admin()) THEN
    RAISE EXCEPTION 'Forbidden: you are not assigned as a judge for this event';
  END IF;

  SELECT * INTO v_session FROM public.qualifying_sessions WHERE event_id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Qualifying session not found';
  END IF;

  SELECT id, title, track_name, event_date INTO v_event FROM public.events WHERE id = p_event_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'username', p.username,
    'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
    'is_chief', (p.id = v_session.chief_judge_id)
  ) ORDER BY COALESCE(NULLIF(trim(p.display_name), ''), p.username)), '[]'::jsonb)
  INTO v_judges
  FROM public.profiles p
  WHERE p.id = ANY(v_session.judge_user_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', qe.id,
    'event_id', qe.event_id,
    'user_id', qe.user_id,
    'run_order', qe.run_order,
    'entry_status', qe.entry_status,
    'driver_number', qe.driver_number_snapshot,
    'car_model', qe.car_model_snapshot,
    'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
    'username', p.username,
    'is_self', (qe.user_id = auth.uid())
  ) ORDER BY qe.run_order ASC, qe.created_at ASC), '[]'::jsonb)
  INTO v_entries
  FROM public.qualifying_entries qe
  JOIN public.profiles p ON p.id = qe.user_id
  WHERE qe.event_id = p_event_id;

  -- 盲打保护：blind_judging = true 时，只有本人已提交过某 (entry_id, run_number)
  -- 或场次已锁分/发布后，数据库才返回其他裁判在该趟的打分
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', qs.id,
    'entry_id', qs.entry_id,
    'run_number', qs.run_number,
    'judge_user_id', qs.judge_user_id,
    'criteria_scores', qs.criteria_scores,
    'total_score', qs.total_score,
    'run_flag', qs.run_flag,
    'comment', qs.comment,
    'revision', qs.revision,
    'updated_at', qs.updated_at
  )), '[]'::jsonb)
  INTO v_scores
  FROM public.qualifying_judge_scores qs
  WHERE qs.event_id = p_event_id
    AND (
      qs.judge_user_id = auth.uid()
      OR NOT v_session.blind_judging
      OR v_session.status IN ('locked', 'published')
      OR EXISTS (
        SELECT 1 FROM public.qualifying_judge_scores mine
        WHERE mine.entry_id = qs.entry_id
          AND mine.run_number = qs.run_number
          AND mine.judge_user_id = auth.uid()
      )
    );

  RETURN jsonb_build_object(
    'session', jsonb_build_object(
      'event_id', v_session.event_id,
      'event_title', v_event.title,
      'track_name', v_event.track_name,
      'event_date', v_event.event_date,
      'status', v_session.status,
      'run_count', v_session.run_count,
      'scoring_mode', v_session.scoring_mode,
      'criteria_schema', v_session.criteria_schema,
      'blind_judging', v_session.blind_judging,
      'cut_size', v_session.cut_size,
      'judge_user_ids', v_session.judge_user_ids,
      'chief_judge_id', v_session.chief_judge_id,
      'published_version', v_session.published_version,
      'published_at', v_session.published_at
    ),
    'judges', v_judges,
    'entries', v_entries,
    'scores', v_scores,
    'current_user_id', auth.uid()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.judge_get_session_sheet(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.judge_get_session_sheet(uuid) TO authenticated;

-- 5.3 裁判提交单趟人工打分（服务端复算总分、禁止自评、锁分不可改）
CREATE OR REPLACE FUNCTION public.judge_submit_score(
  p_entry_id        uuid,
  p_run_number      smallint,
  p_run_flag        text,
  p_criteria_scores jsonb DEFAULT '{}'::jsonb,
  p_total_score     numeric DEFAULT NULL,
  p_comment         text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_entry      public.qualifying_entries%ROWTYPE;
  v_session    public.qualifying_sessions%ROWTYPE;
  v_clean_flag text := COALESCE(NULLIF(trim(p_run_flag), ''), 'normal');
  v_clean_crit jsonb := '{}'::jsonb;
  v_total      numeric(5,2) := 0;
  v_item       jsonb;
  v_key        text;
  v_max        numeric;
  v_val        numeric;
  v_sum        numeric := 0;
  v_comment    text := NULLIF(trim(COALESCE(p_comment, '')), '');
  v_saved      public.qualifying_judge_scores%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_entry FROM public.qualifying_entries WHERE id = p_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Qualifying entry not found';
  END IF;

  IF NOT public.is_event_judge(v_entry.event_id) THEN
    RAISE EXCEPTION 'Forbidden: you are not assigned as a judge for this event';
  END IF;

  -- 严禁参赛裁判给自己打分
  IF v_entry.user_id = auth.uid() THEN
    RAISE EXCEPTION 'Forbidden: judges cannot score their own qualifying run';
  END IF;

  IF v_entry.entry_status <> 'active' THEN
    RAISE EXCEPTION 'Entry is not active for scoring';
  END IF;

  SELECT * INTO v_session FROM public.qualifying_sessions WHERE event_id = v_entry.event_id;
  IF v_session.status <> 'open' THEN
    RAISE EXCEPTION 'Scoring session is not open (current status: %)', v_session.status;
  END IF;

  IF p_run_number < 1 OR p_run_number > v_session.run_count THEN
    RAISE EXCEPTION 'Invalid run number: % (max %)', p_run_number, v_session.run_count;
  END IF;

  IF v_clean_flag NOT IN ('normal', 'zero_spin', 'zero_offtrack', 'zero_incomplete', 'dns') THEN
    RAISE EXCEPTION 'Invalid run flag: %', v_clean_flag;
  END IF;

  IF v_comment IS NOT NULL AND char_length(v_comment) > 500 THEN
    RAISE EXCEPTION 'Comment exceeds 500 characters';
  END IF;

  IF v_clean_flag <> 'normal' THEN
    v_clean_crit := '{}'::jsonb;
    v_total := 0;
  ELSIF v_session.scoring_mode = 'breakdown' THEN
    IF p_criteria_scores IS NULL OR jsonb_typeof(p_criteria_scores) <> 'object' THEN
      RAISE EXCEPTION 'Criteria scores are required in breakdown mode';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_session.criteria_schema)
    LOOP
      v_key := v_item->>'key';
      v_max := (v_item->>'max')::numeric;
      IF NOT (p_criteria_scores ? v_key) OR jsonb_typeof(p_criteria_scores->v_key) <> 'number' THEN
        RAISE EXCEPTION 'Missing or invalid numeric score for criterion: %', v_key;
      END IF;
      v_val := round((p_criteria_scores->>v_key)::numeric, 2);
      IF v_val < 0 OR v_val > v_max THEN
        RAISE EXCEPTION 'Score for % must be between 0 and %', v_key, v_max;
      END IF;
      v_clean_crit := jsonb_set(v_clean_crit, ARRAY[v_key], to_jsonb(v_val), true);
      v_sum := v_sum + v_val;
    END LOOP;
    IF v_sum < 0 OR v_sum > 100 THEN
      RAISE EXCEPTION 'Total score (%) must be between 0 and 100', v_sum;
    END IF;
    v_total := round(v_sum, 2);
  ELSE
    IF p_total_score IS NULL THEN
      RAISE EXCEPTION 'Total score is required in total_only mode';
    END IF;
    v_total := round(p_total_score, 2);
    IF v_total < 0 OR v_total > 100 THEN
      RAISE EXCEPTION 'Total score must be between 0 and 100';
    END IF;
    v_clean_crit := '{}'::jsonb;
  END IF;

  INSERT INTO public.qualifying_judge_scores (
    event_id, entry_id, run_number, judge_user_id,
    criteria_scores, total_score, run_flag, comment, revision, submitted_at, updated_at
  )
  VALUES (
    v_entry.event_id, v_entry.id, p_run_number, auth.uid(),
    v_clean_crit, v_total, v_clean_flag, v_comment, 1, now(), now()
  )
  ON CONFLICT (entry_id, run_number, judge_user_id) DO UPDATE SET
    criteria_scores = EXCLUDED.criteria_scores,
    total_score     = EXCLUDED.total_score,
    run_flag        = EXCLUDED.run_flag,
    comment         = EXCLUDED.comment,
    revision        = public.qualifying_judge_scores.revision + 1,
    updated_at      = now()
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'success', true,
    'score', jsonb_build_object(
      'id', v_saved.id,
      'entry_id', v_saved.entry_id,
      'run_number', v_saved.run_number,
      'judge_user_id', v_saved.judge_user_id,
      'criteria_scores', v_saved.criteria_scores,
      'total_score', v_saved.total_score,
      'run_flag', v_saved.run_flag,
      'comment', v_saved.comment,
      'revision', v_saved.revision,
      'updated_at', v_saved.updated_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.judge_submit_score(uuid, smallint, text, jsonb, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.judge_submit_score(uuid, smallint, text, jsonb, numeric, text) TO authenticated;

-- --------------------------------------------------------------------------
-- 6. 管理员总控 RPC（均校验 public.is_csdc_admin()）
-- --------------------------------------------------------------------------

-- 6.1 列出可选分站及排位状态 + 可指派裁判候选账号
CREATE OR REPLACE FUNCTION public.admin_list_qualifying_events()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_events jsonb;
  v_users  jsonb;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'event_id', e.id,
    'title', e.title,
    'track_name', e.track_name,
    'event_date', e.event_date,
    'event_status', e.status,
    'has_session', (s.event_id IS NOT NULL),
    'session_status', COALESCE(s.status, 'unconfigured'),
    'judge_count', COALESCE(array_length(s.judge_user_ids, 1), 0),
    'entry_count', (SELECT count(*) FROM public.qualifying_entries qe WHERE qe.event_id = e.id),
    'published_version', COALESCE(s.published_version, 0)
  ) ORDER BY e.event_date DESC NULLS LAST, e.title ASC), '[]'::jsonb)
  INTO v_events
  FROM public.events e
  LEFT JOIN public.qualifying_sessions s ON s.event_id = e.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'username', p.username,
    'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
    'role', p.role
  ) ORDER BY COALESCE(NULLIF(trim(p.display_name), ''), p.username)), '[]'::jsonb)
  INTO v_users
  FROM public.profiles p
  WHERE p.account_status = 'approved';

  RETURN jsonb_build_object('events', v_events, 'approved_users', v_users);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_qualifying_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_qualifying_events() TO authenticated;

-- 6.2 创建/更新分站排位配置、裁判名单与状态
CREATE OR REPLACE FUNCTION public.admin_upsert_qualifying_session(
  p_event_id                 uuid,
  p_status                   text DEFAULT 'draft',
  p_run_count                smallint DEFAULT 2,
  p_scoring_mode             text DEFAULT 'breakdown',
  p_criteria_schema          jsonb DEFAULT NULL,
  p_blind_judging            boolean DEFAULT true,
  p_require_vehicle_approved boolean DEFAULT true,
  p_cut_size                 smallint DEFAULT 16,
  p_judge_user_ids           uuid[] DEFAULT '{}'::uuid[],
  p_chief_judge_id           uuid DEFAULT NULL,
  p_reason                   text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.qualifying_sessions%ROWTYPE;
  v_schema   jsonb;
  v_judges   uuid[];
  v_saved    public.qualifying_sessions%ROWTYPE;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.events WHERE id = p_event_id) THEN
    RAISE EXCEPTION 'Event not found';
  END IF;

  IF p_status NOT IN ('draft', 'open', 'locked', 'published') THEN
    RAISE EXCEPTION 'Invalid session status: %', p_status;
  END IF;

  SELECT * INTO v_existing FROM public.qualifying_sessions WHERE event_id = p_event_id;

  -- 发布状态只能通过 admin_publish_qualifying_results 进入
  IF p_status = 'published' AND COALESCE(v_existing.status, '') <> 'published' THEN
    RAISE EXCEPTION 'Use admin_publish_qualifying_results to publish results';
  END IF;

  -- 从 published 解锁重开时强制要求填写原因
  IF v_existing.status = 'published' AND p_status IN ('open', 'locked') AND char_length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Reason (at least 3 chars) is required to reopen a published session';
  END IF;

  v_schema := COALESCE(
    p_criteria_schema,
    v_existing.criteria_schema,
    '[{"key":"line","label":"走线 Line","max":35},{"key":"angle","label":"角度 Angle","max":35},{"key":"style","label":"风格 Style","max":30}]'::jsonb
  );
  PERFORM public._qualifying_validate_schema(v_schema);

  SELECT COALESCE(array_agg(DISTINCT u.id), '{}'::uuid[])
  INTO v_judges
  FROM unnest(COALESCE(p_judge_user_ids, '{}'::uuid[])) AS x(uid)
  JOIN public.profiles u ON u.id = x.uid
  WHERE u.account_status = 'approved';

  IF p_status IN ('open', 'locked') AND COALESCE(array_length(v_judges, 1), 0) = 0 THEN
    RAISE EXCEPTION 'At least one approved judge must be assigned before opening scoring';
  END IF;

  IF p_chief_judge_id IS NOT NULL AND NOT (p_chief_judge_id = ANY(v_judges)) THEN
    RAISE EXCEPTION 'Chief judge must be included in judge_user_ids';
  END IF;

  INSERT INTO public.qualifying_sessions (
    event_id, status, run_count, scoring_mode, criteria_schema,
    blind_judging, require_vehicle_approved, cut_size,
    judge_user_ids, chief_judge_id, updated_at
  )
  VALUES (
    p_event_id, p_status, p_run_count, p_scoring_mode, v_schema,
    COALESCE(p_blind_judging, true), COALESCE(p_require_vehicle_approved, true), p_cut_size,
    v_judges, p_chief_judge_id, now()
  )
  ON CONFLICT (event_id) DO UPDATE SET
    status                   = EXCLUDED.status,
    run_count                = EXCLUDED.run_count,
    scoring_mode             = EXCLUDED.scoring_mode,
    criteria_schema          = EXCLUDED.criteria_schema,
    blind_judging            = EXCLUDED.blind_judging,
    require_vehicle_approved = EXCLUDED.require_vehicle_approved,
    cut_size                 = EXCLUDED.cut_size,
    judge_user_ids           = EXCLUDED.judge_user_ids,
    chief_judge_id           = EXCLUDED.chief_judge_id,
    updated_at               = now()
  RETURNING * INTO v_saved;

  PERFORM public._qualifying_write_audit_log(
    'qualifying_upsert_session',
    p_event_id,
    NULL,
    jsonb_build_object(
      'status', v_saved.status,
      'run_count', v_saved.run_count,
      'scoring_mode', v_saved.scoring_mode,
      'judge_count', COALESCE(array_length(v_saved.judge_user_ids, 1), 0),
      'reason', NULLIF(trim(COALESCE(p_reason, '')), '')
    )
  );

  RETURN jsonb_build_object('success', true, 'status', v_saved.status, 'event_id', v_saved.event_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_qualifying_session(uuid, text, smallint, text, jsonb, boolean, boolean, smallint, uuid[], uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_qualifying_session(uuid, text, smallint, text, jsonb, boolean, boolean, smallint, uuid[], uuid, text) TO authenticated;

-- 6.3 从已通过报名（及可选车检）名单同步排位发车名单（保留已有成绩不误删）
CREATE OR REPLACE FUNCTION public.admin_sync_qualifying_entries(
  p_event_id                 uuid,
  p_require_vehicle_approved boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_season_id uuid;
  v_max_order integer;
  v_added     integer := 0;
  v_row       record;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  SELECT season_id INTO v_season_id FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found';
  END IF;

  INSERT INTO public.qualifying_sessions (event_id)
  VALUES (p_event_id)
  ON CONFLICT (event_id) DO NOTHING;

  SELECT COALESCE(max(run_order), 0) INTO v_max_order
  FROM public.qualifying_entries WHERE event_id = p_event_id;

  FOR v_row IN
    SELECT
      r.user_id,
      dsn.driver_number,
      evr.car_model
    FROM public.registrations r
    LEFT JOIN public.driver_season_numbers dsn
      ON dsn.season_id = v_season_id AND dsn.user_id = r.user_id
    LEFT JOIN public.event_vehicle_reviews evr
      ON evr.event_id = r.event_id AND evr.user_id = r.user_id
    WHERE r.event_id = p_event_id
      AND r.status = 'approved'
      AND (NOT COALESCE(p_require_vehicle_approved, true) OR evr.review_status = 'approved')
    ORDER BY dsn.driver_number NULLS LAST, r.created_at ASC
  LOOP
    INSERT INTO public.qualifying_entries (
      event_id, user_id, run_order, entry_status, driver_number_snapshot, car_model_snapshot
    )
    VALUES (
      p_event_id, v_row.user_id, v_max_order + 1, 'active', v_row.driver_number, v_row.car_model
    )
    ON CONFLICT (event_id, user_id) DO UPDATE SET
      driver_number_snapshot = COALESCE(EXCLUDED.driver_number_snapshot, public.qualifying_entries.driver_number_snapshot),
      car_model_snapshot     = COALESCE(EXCLUDED.car_model_snapshot, public.qualifying_entries.car_model_snapshot),
      updated_at             = now();

    IF FOUND THEN
      SELECT COALESCE(max(run_order), v_max_order) INTO v_max_order
      FROM public.qualifying_entries WHERE event_id = p_event_id;
      v_added := v_added + 1;
    END IF;
  END LOOP;

  PERFORM public._qualifying_write_audit_log(
    'qualifying_sync_entries',
    p_event_id,
    NULL,
    jsonb_build_object('synced_count', v_added, 'require_vehicle_approved', p_require_vehicle_approved)
  );

  RETURN jsonb_build_object('success', true, 'synced_count', v_added);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_sync_qualifying_entries(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_sync_qualifying_entries(uuid, boolean) TO authenticated;

-- 6.4 调整发车顺位或同分人工裁定顺序
CREATE OR REPLACE FUNCTION public.admin_reorder_qualifying_entries(
  p_event_id          uuid,
  p_ordered_entry_ids uuid[],
  p_mode              text DEFAULT 'run_order'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_idx integer := 0;
  v_id  uuid;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  IF p_mode NOT IN ('run_order', 'manual_tiebreak') THEN
    RAISE EXCEPTION 'Invalid reorder mode: %', p_mode;
  END IF;

  FOREACH v_id IN ARRAY COALESCE(p_ordered_entry_ids, '{}'::uuid[])
  LOOP
    v_idx := v_idx + 1;
    IF p_mode = 'run_order' THEN
      UPDATE public.qualifying_entries
      SET run_order = v_idx, updated_at = now()
      WHERE id = v_id AND event_id = p_event_id;
    ELSE
      UPDATE public.qualifying_entries
      SET manual_tiebreak_order = v_idx, updated_at = now()
      WHERE id = v_id AND event_id = p_event_id;
    END IF;
  END LOOP;

  PERFORM public._qualifying_write_audit_log(
    'qualifying_reorder_entries',
    p_event_id,
    NULL,
    jsonb_build_object('mode', p_mode, 'count', v_idx)
  );

  RETURN jsonb_build_object('success', true, 'updated', v_idx);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reorder_qualifying_entries(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reorder_qualifying_entries(uuid, uuid[], text) TO authenticated;

-- 6.5 获取管理总控全景数据（无盲打遮蔽，含全部裁判原始打分）
CREATE OR REPLACE FUNCTION public.admin_get_qualifying_overview(p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event   record;
  v_session public.qualifying_sessions%ROWTYPE;
  v_judges  jsonb;
  v_entries jsonb;
  v_scores  jsonb;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  SELECT id, title, track_name, event_date, status INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found';
  END IF;

  SELECT * INTO v_session FROM public.qualifying_sessions WHERE event_id = p_event_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'username', p.username,
    'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
    'is_chief', (v_session.event_id IS NOT NULL AND p.id = v_session.chief_judge_id)
  ) ORDER BY COALESCE(NULLIF(trim(p.display_name), ''), p.username)), '[]'::jsonb)
  INTO v_judges
  FROM public.profiles p
  WHERE v_session.event_id IS NOT NULL AND p.id = ANY(v_session.judge_user_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', qe.id,
    'event_id', qe.event_id,
    'user_id', qe.user_id,
    'run_order', qe.run_order,
    'entry_status', qe.entry_status,
    'driver_number', qe.driver_number_snapshot,
    'car_model', qe.car_model_snapshot,
    'manual_tiebreak_order', qe.manual_tiebreak_order,
    'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
    'username', p.username,
    'published_rank', qe.published_rank,
    'published_best_score', qe.published_best_score,
    'published_second_score', qe.published_second_score,
    'qualified_for_tandem', qe.qualified_for_tandem
  ) ORDER BY qe.run_order ASC, qe.created_at ASC), '[]'::jsonb)
  INTO v_entries
  FROM public.qualifying_entries qe
  JOIN public.profiles p ON p.id = qe.user_id
  WHERE qe.event_id = p_event_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', qs.id,
    'entry_id', qs.entry_id,
    'run_number', qs.run_number,
    'judge_user_id', qs.judge_user_id,
    'criteria_scores', qs.criteria_scores,
    'total_score', qs.total_score,
    'run_flag', qs.run_flag,
    'comment', qs.comment,
    'revision', qs.revision,
    'updated_at', qs.updated_at
  )), '[]'::jsonb)
  INTO v_scores
  FROM public.qualifying_judge_scores qs
  WHERE qs.event_id = p_event_id;

  RETURN jsonb_build_object(
    'session', CASE WHEN v_session.event_id IS NULL THEN jsonb_build_object(
      'event_id', v_event.id,
      'event_title', v_event.title,
      'track_name', v_event.track_name,
      'event_date', v_event.event_date,
      'status', 'draft',
      'run_count', 2,
      'scoring_mode', 'breakdown',
      'criteria_schema', '[{"key":"line","label":"走线 Line","max":35},{"key":"angle","label":"角度 Angle","max":35},{"key":"style","label":"风格 Style","max":30}]'::jsonb,
      'blind_judging', true,
      'require_vehicle_approved', true,
      'cut_size', 16,
      'judge_user_ids', '[]'::jsonb,
      'chief_judge_id', NULL,
      'published_version', 0,
      'published_at', NULL
    ) ELSE jsonb_build_object(
      'event_id', v_session.event_id,
      'event_title', v_event.title,
      'track_name', v_event.track_name,
      'event_date', v_event.event_date,
      'status', v_session.status,
      'run_count', v_session.run_count,
      'scoring_mode', v_session.scoring_mode,
      'criteria_schema', v_session.criteria_schema,
      'blind_judging', v_session.blind_judging,
      'require_vehicle_approved', v_session.require_vehicle_approved,
      'cut_size', v_session.cut_size,
      'judge_user_ids', v_session.judge_user_ids,
      'chief_judge_id', v_session.chief_judge_id,
      'published_version', v_session.published_version,
      'published_at', v_session.published_at
    ) END,
    'judges', v_judges,
    'entries', v_entries,
    'scores', v_scores
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_qualifying_overview(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_qualifying_overview(uuid) TO authenticated;

-- 6.6 管理员/裁判长人工核对确认后原子发布正式排位成绩
CREATE OR REPLACE FUNCTION public.admin_publish_qualifying_results(
  p_event_id         uuid,
  p_expected_version integer,
  p_manual_order     uuid[] DEFAULT NULL,
  p_reason           text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session     public.qualifying_sessions%ROWTYPE;
  v_entry       record;
  v_run_num     smallint;
  v_missing     integer := 0;
  v_rank        integer := 0;
  v_idx         integer := 0;
  v_id          uuid;
  v_new_version integer;
  v_run_json    jsonb;
  v_best        numeric(5,2);
  v_second      numeric(5,2);
  v_expected_j  integer;
  v_actual_j    integer;
BEGIN
  IF NOT public.is_csdc_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin only';
  END IF;

  SELECT * INTO v_session FROM public.qualifying_sessions WHERE event_id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Qualifying session not found';
  END IF;

  IF v_session.published_version <> COALESCE(p_expected_version, -1) THEN
    RAISE EXCEPTION 'Version conflict: please refresh before publishing';
  END IF;

  IF v_session.status <> 'locked' THEN
    RAISE EXCEPTION 'Session must be locked before publishing (current status: %)', v_session.status;
  END IF;

  IF COALESCE(array_length(v_session.judge_user_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'No judges assigned to this session';
  END IF;

  -- 应用可选人工同分排序
  IF p_manual_order IS NOT NULL AND array_length(p_manual_order, 1) > 0 THEN
    FOREACH v_id IN ARRAY p_manual_order
    LOOP
      v_idx := v_idx + 1;
      UPDATE public.qualifying_entries
      SET manual_tiebreak_order = v_idx, updated_at = now()
      WHERE id = v_id AND event_id = p_event_id;
    END LOOP;
  END IF;

  -- 核验：所有 active 车手的每一趟都必须收齐全部有效裁判打分（自评除外）
  FOR v_entry IN
    SELECT id, user_id FROM public.qualifying_entries
    WHERE event_id = p_event_id AND entry_status = 'active'
  LOOP
    SELECT count(*) INTO v_expected_j
    FROM unnest(v_session.judge_user_ids) AS jid
    WHERE jid <> v_entry.user_id;

    IF v_expected_j = 0 THEN
      RAISE EXCEPTION 'An entry has no eligible judges after excluding self-judging';
    END IF;

    FOR v_run_num IN 1..v_session.run_count
    LOOP
      SELECT count(*) INTO v_actual_j
      FROM public.qualifying_judge_scores qs
      WHERE qs.entry_id = v_entry.id
        AND qs.run_number = v_run_num
        AND qs.judge_user_id = ANY(v_session.judge_user_ids)
        AND qs.judge_user_id <> v_entry.user_id;

      IF v_actual_j < v_expected_j THEN
        v_missing := v_missing + (v_expected_j - v_actual_j);
      END IF;
    END LOOP;
  END LOOP;

  IF v_missing > 0 THEN
    RAISE EXCEPTION 'Cannot publish: % required judge score(s) are still missing', v_missing;
  END IF;

  -- 清空旧快照
  UPDATE public.qualifying_entries
  SET published_rank = NULL,
      published_best_score = NULL,
      published_second_score = NULL,
      published_run_summaries = NULL,
      qualified_for_tandem = false,
      published_at = NULL
  WHERE event_id = p_event_id;

  -- 计算平均分并按 最高趟 -> 次高趟 -> 人工裁定序 -> 发车顺位 排名
  FOR v_entry IN
    WITH per_run AS (
      SELECT
        qe.id AS entry_id,
        gs.run_number,
        round(avg(qs.total_score)::numeric, 2) AS avg_score
      FROM public.qualifying_entries qe
      CROSS JOIN generate_series(1, v_session.run_count) AS gs(run_number)
      LEFT JOIN public.qualifying_judge_scores qs
        ON qs.entry_id = qe.id
       AND qs.run_number = gs.run_number
       AND qs.judge_user_id = ANY(v_session.judge_user_ids)
       AND qs.judge_user_id <> qe.user_id
      WHERE qe.event_id = p_event_id AND qe.entry_status = 'active'
      GROUP BY qe.id, gs.run_number
    ),
    ranked_runs AS (
      SELECT
        entry_id,
        run_number,
        COALESCE(avg_score, 0)::numeric(5,2) AS avg_score,
        row_number() OVER (PARTITION BY entry_id ORDER BY COALESCE(avg_score, 0) DESC, run_number ASC) AS rn
      FROM per_run
    ),
    summary AS (
      SELECT
        qe.id AS entry_id,
        qe.run_order,
        qe.manual_tiebreak_order,
        COALESCE(max(rr.avg_score) FILTER (WHERE rr.rn = 1), 0)::numeric(5,2) AS best_score,
        COALESCE(max(rr.avg_score) FILTER (WHERE rr.rn = 2), 0)::numeric(5,2) AS second_score,
        jsonb_agg(jsonb_build_object(
          'run_number', rr.run_number,
          'average', rr.avg_score
        ) ORDER BY rr.run_number ASC) AS run_summaries
      FROM public.qualifying_entries qe
      JOIN ranked_runs rr ON rr.entry_id = qe.id
      WHERE qe.event_id = p_event_id AND qe.entry_status = 'active'
      GROUP BY qe.id, qe.run_order, qe.manual_tiebreak_order
    )
    SELECT * FROM summary
    ORDER BY
      (best_score > 0) DESC,
      best_score DESC,
      second_score DESC,
      COALESCE(manual_tiebreak_order, 2147483647) ASC,
      run_order ASC
  LOOP
    v_rank := v_rank + 1;
    v_best := v_entry.best_score;
    v_second := v_entry.second_score;
    v_run_json := v_entry.run_summaries;

    UPDATE public.qualifying_entries
    SET published_rank          = v_rank,
        published_best_score    = v_best,
        published_second_score  = v_second,
        published_run_summaries = v_run_json,
        qualified_for_tandem    = (v_best > 0 AND v_rank <= v_session.cut_size),
        published_at            = now(),
        updated_at              = now()
    WHERE id = v_entry.entry_id;
  END LOOP;

  v_new_version := v_session.published_version + 1;

  UPDATE public.qualifying_sessions
  SET status            = 'published',
      published_version = v_new_version,
      published_at      = now(),
      published_by      = auth.uid(),
      updated_at        = now()
  WHERE event_id = p_event_id;

  PERFORM public._qualifying_write_audit_log(
    'qualifying_publish_results',
    p_event_id,
    NULL,
    jsonb_build_object(
      'published_version', v_new_version,
      'ranked_count', v_rank,
      'reason', NULLIF(trim(COALESCE(p_reason, '')), '')
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'published_version', v_new_version,
    'ranked_count', v_rank
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_publish_qualifying_results(uuid, integer, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_publish_qualifying_results(uuid, integer, uuid[], text) TO authenticated;

-- --------------------------------------------------------------------------
-- 7. 公开榜单与车手个人成绩 RPC
-- --------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.qualifying_list_published_events()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'event_id', s.event_id,
    'event_title', e.title,
    'track_name', e.track_name,
    'event_date', e.event_date,
    'cut_size', s.cut_size,
    'run_count', s.run_count,
    'published_version', s.published_version,
    'published_at', s.published_at
  ) ORDER BY e.event_date DESC NULLS LAST), '[]'::jsonb)
  FROM public.qualifying_sessions s
  JOIN public.events e ON e.id = s.event_id
  WHERE s.status = 'published';
$$;

REVOKE ALL ON FUNCTION public.qualifying_list_published_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qualifying_list_published_events() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.qualifying_get_public_results(p_event_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM public.qualifying_sessions s
      WHERE s.event_id = p_event_id AND s.status = 'published'
    ) THEN jsonb_build_object('published', false, 'rows', '[]'::jsonb)
    ELSE jsonb_build_object(
      'published', true,
      'session', (
        SELECT jsonb_build_object(
          'event_id', s.event_id,
          'event_title', e.title,
          'track_name', e.track_name,
          'event_date', e.event_date,
          'run_count', s.run_count,
          'cut_size', s.cut_size,
          'published_version', s.published_version,
          'published_at', s.published_at
        )
        FROM public.qualifying_sessions s
        JOIN public.events e ON e.id = s.event_id
        WHERE s.event_id = p_event_id
      ),
      'rows', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'rank', qe.published_rank,
          'driver_number', qe.driver_number_snapshot,
          'display_name', COALESCE(NULLIF(trim(p.display_name), ''), p.username),
          'car_model', qe.car_model_snapshot,
          'best_score', qe.published_best_score,
          'second_score', qe.published_second_score,
          'run_summaries', qe.published_run_summaries,
          'qualified_for_tandem', qe.qualified_for_tandem,
          'qualifying_points', qe.qualifying_points
        ) ORDER BY qe.published_rank ASC)
        FROM public.qualifying_entries qe
        JOIN public.profiles p ON p.id = qe.user_id
        WHERE qe.event_id = p_event_id
          AND qe.published_rank IS NOT NULL
      ), '[]'::jsonb)
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.qualifying_get_public_results(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qualifying_get_public_results(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.qualifying_get_my_results()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'event_id', qe.event_id,
    'event_title', e.title,
    'rank', qe.published_rank,
    'best_score', qe.published_best_score,
    'second_score', qe.published_second_score,
    'qualified_for_tandem', qe.qualified_for_tandem,
    'run_summaries', qe.published_run_summaries,
    'published_at', qe.published_at,
    'comments', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'run_number', qs.run_number,
        'comment', qs.comment
      ) ORDER BY qs.run_number ASC)
      FROM public.qualifying_judge_scores qs
      WHERE qs.entry_id = qe.id
        AND qs.comment IS NOT NULL
        AND trim(qs.comment) <> ''
    ), '[]'::jsonb)
  ) ORDER BY qe.published_at DESC NULLS LAST), '[]'::jsonb)
  FROM public.qualifying_entries qe
  JOIN public.qualifying_sessions s ON s.event_id = qe.event_id
  JOIN public.events e ON e.id = qe.event_id
  WHERE qe.user_id = auth.uid()
    AND s.status = 'published'
    AND qe.published_rank IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.qualifying_get_my_results() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qualifying_get_my_results() TO authenticated;

COMMIT;
