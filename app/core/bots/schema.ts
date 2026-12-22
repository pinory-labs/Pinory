/** Keep only mounted grants already effective when saving becomes a single action. */
export const botCommittedDataAccessSchema = String.raw`
  UPDATE bots AS b SET data_access=json_object(
    'directories',json((SELECT json_group_array(d.value) FROM json_each(b.data_access,'$.directories') d
      WHERE EXISTS(SELECT 1 FROM bot_versions v,json_each(v.manifest,'$.dataAccess.directories') mounted
        WHERE v.bot_id=b.id AND v.digest=b.live_digest AND mounted.value=d.value))),
    'extensionData',json((SELECT json_group_array(d.value) FROM json_each(b.data_access,'$.extensionData') d
      WHERE d.value='plugin:pi-secrets-local' OR EXISTS(
        SELECT 1 FROM bot_versions v,json_each(v.manifest,'$.dataAccess.extensionData') mounted
        WHERE v.bot_id=b.id AND v.digest=b.live_digest AND mounted.value=d.value)))
  ) WHERE b.live_digest IS NOT NULL;
`;

export const botSchema = String.raw`
  CREATE TABLE bots (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES project_agents(id) ON DELETE CASCADE, owner_id TEXT NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL, shortcut INTEGER NOT NULL DEFAULT 0 CHECK(shortcut IN (0,1)),
    live_digest TEXT, service_state TEXT NOT NULL DEFAULT 'private'
      CHECK(service_state IN ('private','live','paused','retired')),
    created_at INTEGER NOT NULL, UNIQUE(project_id,agent_id,owner_id)
  ) STRICT;
  CREATE TABLE bot_versions (
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE, digest TEXT NOT NULL,
    manifest TEXT NOT NULL CHECK(json_valid(manifest)), verified_at INTEGER,
    created_at INTEGER NOT NULL, PRIMARY KEY(bot_id,digest)
  ) STRICT;
  CREATE TABLE bot_runs (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, caller_id TEXT NOT NULL, request_id TEXT NOT NULL,
    request_hash TEXT NOT NULL, input TEXT CHECK(input IS NULL OR json_valid(input)),
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled')),
    result TEXT CHECK(result IS NULL OR json_valid(result)), error_code TEXT, lease_until INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    FOREIGN KEY(bot_id,digest) REFERENCES bot_versions(bot_id,digest),
    UNIQUE(bot_id,caller_id,request_id)
  ) STRICT;
  CREATE INDEX bot_runs_dispatch ON bot_runs(status,created_at);
  CREATE INDEX bot_runs_caller ON bot_runs(bot_id,caller_id,created_at DESC);
`;

export const hostedBotSchema = String.raw`
  CREATE TABLE bot_publications (
    bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
    product TEXT NOT NULL UNIQUE
  ) STRICT;
  ALTER TABLE bot_versions ADD COLUMN nominated INTEGER NOT NULL DEFAULT 0 CHECK(nominated IN (0,1));
  ALTER TABLE bot_runs ADD COLUMN product TEXT;
  ALTER TABLE bot_runs ADD COLUMN account_subject TEXT;
  ALTER TABLE bot_runs ADD COLUMN maximum_units INTEGER;
  ALTER TABLE bot_runs ADD COLUMN usage_pending INTEGER NOT NULL DEFAULT 0 CHECK(usage_pending IN (0,1));
  ALTER TABLE bot_runs ADD COLUMN charged_units TEXT;
  CREATE INDEX bot_runs_pending ON bot_runs(updated_at) WHERE usage_pending=1;
`;

export const botReceiptSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN invocation_receipt TEXT;
`;
export const botFilesSchema = String.raw`
  CREATE TABLE bot_run_files (
    run_id TEXT NOT NULL REFERENCES bot_runs(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('input','output')),
    position INTEGER NOT NULL CHECK(position>=0),
    name TEXT NOT NULL, content BLOB NOT NULL,
    PRIMARY KEY(run_id,direction,position)
  ) STRICT;
`;

export const botReferenceSchema = String.raw`
  CREATE TABLE bot_reference_files (
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(bot_id,digest)
  ) STRICT;
  CREATE TABLE bot_reference_drafts (
    bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
    files TEXT NOT NULL CHECK(json_valid(files))
  ) STRICT;
`;

/** Drop author-upload drafts; retain only bytes pinned by older immutable Bot versions. */
export const botReferenceRetirementSchema = String.raw`
  DELETE FROM bot_reference_drafts;
  DELETE FROM bot_reference_files AS f WHERE NOT EXISTS(
    SELECT 1 FROM bot_versions v, json_each(v.manifest,'$.references') r
    WHERE v.bot_id=f.bot_id AND json_extract(r.value,'$.digest')=f.digest
  );
  DROP TABLE bot_reference_drafts;
`;

export const botConversationSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN conversation_id TEXT;
  ALTER TABLE bot_runs ADD COLUMN message_text TEXT;
  CREATE INDEX bot_runs_conversation ON bot_runs(bot_id,caller_id,conversation_id)
    WHERE conversation_id IS NOT NULL;
`;

export const botConversationAttachmentsSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN message_attachments TEXT CHECK(message_attachments IS NULL OR json_valid(message_attachments));
`;

export const botPresentationSchema = String.raw`
  ALTER TABLE bots ADD COLUMN local_name TEXT;
  CREATE TABLE bot_directory_aliases (
    account_scope TEXT NOT NULL, product TEXT NOT NULL, name TEXT NOT NULL,
    PRIMARY KEY(account_scope,product)
  ) STRICT;
`;

export const botProfileSchema = String.raw`
  ALTER TABLE bots ADD COLUMN duty TEXT;
  ALTER TABLE bots ADD COLUMN context_budget INTEGER;
`;

export const botPresentationProfilesSchema = String.raw`
  ALTER TABLE bots RENAME COLUMN local_name TO name_override;
  UPDATE bots SET name_override=coalesce(
    (SELECT json_extract(v.manifest,'$.name') FROM bot_versions v
      WHERE v.bot_id=bots.id AND v.digest=bots.live_digest AND v.nominated=1),
    (SELECT json_extract(v.manifest,'$.name') FROM bot_versions v
      WHERE v.bot_id=bots.id AND v.nominated=1 ORDER BY v.created_at DESC LIMIT 1)
  ) WHERE name_override IS NULL;
  ALTER TABLE bot_directory_aliases ADD COLUMN description TEXT NOT NULL DEFAULT '';
`;

export const botDataLifecycleSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1));
  ALTER TABLE bot_runs ADD COLUMN settlement_digest TEXT;
  CREATE TABLE bot_deleted_conversations (
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    PRIMARY KEY(bot_id,caller_id,conversation_id)
  ) STRICT;
  ALTER TABLE bot_directory_aliases ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1));
`;

export const botOutputRetentionSchema = String.raw`
  ALTER TABLE bots ADD COLUMN output_retention_days INTEGER NOT NULL DEFAULT 7 CHECK(output_retention_days BETWEEN 1 AND 30);
  ALTER TABLE bot_runs ADD COLUMN outputs_expire_at INTEGER;
  UPDATE bot_runs SET outputs_expire_at=updated_at+604800000 WHERE EXISTS(
    SELECT 1 FROM bot_run_files f WHERE f.run_id=bot_runs.id AND f.direction='output');
  CREATE INDEX bot_runs_output_expiry ON bot_runs(outputs_expire_at) WHERE outputs_expire_at IS NOT NULL;
`;

export const botFileMaintenanceSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN outputs_pending INTEGER NOT NULL DEFAULT 0 CHECK(outputs_pending IN (0,1));
  UPDATE bot_runs SET outputs_pending=1 WHERE outputs_expire_at IS NOT NULL AND EXISTS(
    SELECT 1 FROM bot_run_files WHERE run_id=bot_runs.id AND direction='output');
  DROP INDEX bot_runs_output_expiry;
  CREATE INDEX bot_runs_pending_outputs ON bot_runs(outputs_expire_at,id) WHERE outputs_pending=1;
  CREATE TABLE bot_file_usage (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), bytes INTEGER NOT NULL CHECK(bytes>=0)
  ) STRICT;
  INSERT INTO bot_file_usage SELECT 1,coalesce(sum(length(content)),0) FROM bot_run_files;
  CREATE TRIGGER bot_file_usage_insert AFTER INSERT ON bot_run_files BEGIN
    UPDATE bot_file_usage SET bytes=bytes+length(NEW.content) WHERE singleton=1;
  END;
  CREATE TRIGGER bot_file_usage_delete AFTER DELETE ON bot_run_files BEGIN
    UPDATE bot_file_usage SET bytes=bytes-length(OLD.content) WHERE singleton=1;
  END;
`;

export const botPromptContextSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN context_through INTEGER;
  CREATE INDEX bot_runs_completed_context ON bot_runs(bot_id,caller_id,conversation_id)
    WHERE status='completed' AND hidden=0 AND conversation_id IS NOT NULL;
  CREATE INDEX bot_runs_idle_expiry ON bot_runs(updated_at)
    WHERE status IN ('completed','failed','cancelled') AND usage_pending=0 AND outputs_pending=0;
  CREATE TABLE bot_prompt_attachments (
    run_id TEXT PRIMARY KEY REFERENCES bot_runs(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes>0),
    blocks TEXT NOT NULL CHECK(json_valid(blocks))
  ) STRICT;
  CREATE INDEX bot_prompt_attachment_expiry ON bot_prompt_attachments(expires_at,run_id);
  CREATE TABLE bot_prompt_usage (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), bytes INTEGER NOT NULL CHECK(bytes>=0)
  ) STRICT;
  INSERT INTO bot_prompt_usage VALUES(1,0);
  CREATE TRIGGER bot_prompt_usage_insert AFTER INSERT ON bot_prompt_attachments BEGIN
    UPDATE bot_prompt_usage SET bytes=bytes+NEW.bytes WHERE singleton=1;
  END;
  CREATE TRIGGER bot_prompt_usage_delete AFTER DELETE ON bot_prompt_attachments BEGIN
    UPDATE bot_prompt_usage SET bytes=bytes-OLD.bytes WHERE singleton=1;
  END;
  ALTER TABLE bot_deleted_conversations ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0;
  UPDATE bot_deleted_conversations SET deleted_at=unixepoch()*1000;
  CREATE INDEX bot_deleted_conversations_expiry ON bot_deleted_conversations(deleted_at);
  ALTER TABLE bot_versions ADD COLUMN superseded_at INTEGER;
`;

export const botHostStorageSchema = String.raw`
  CREATE TABLE bot_host_storage (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    retention_days INTEGER NOT NULL CHECK(retention_days BETWEEN 1 AND 30),
    total_mib INTEGER NOT NULL CHECK(total_mib BETWEEN 1 AND 1024)
  ) STRICT;
  ALTER TABLE bots ADD COLUMN prompt_attachment_mib INTEGER CHECK(prompt_attachment_mib BETWEEN 0 AND 1024);
  ALTER TABLE bots ADD COLUMN prompt_attachment_bytes INTEGER NOT NULL DEFAULT 0 CHECK(prompt_attachment_bytes>=0);
  ALTER TABLE bot_prompt_attachments ADD COLUMN bot_id TEXT;
  UPDATE bot_prompt_attachments SET bot_id=(SELECT bot_id FROM bot_runs WHERE id=run_id);
  UPDATE bots SET prompt_attachment_bytes=usage.bytes
    FROM (SELECT bot_id,sum(bytes) AS bytes FROM bot_prompt_attachments GROUP BY bot_id) usage
    WHERE bots.id=usage.bot_id;
  CREATE TRIGGER bot_prompt_owner_insert AFTER INSERT ON bot_prompt_attachments BEGIN
    SELECT CASE WHEN NEW.bot_id IS NULL OR NEW.bot_id IS NOT (SELECT bot_id FROM bot_runs WHERE id=NEW.run_id)
      THEN RAISE(ABORT,'invalid bot prompt owner') END;
    UPDATE bots SET prompt_attachment_bytes=prompt_attachment_bytes+NEW.bytes WHERE id=NEW.bot_id;
  END;
  CREATE TRIGGER bot_prompt_owner_delete AFTER DELETE ON bot_prompt_attachments BEGIN
    UPDATE bots SET prompt_attachment_bytes=prompt_attachment_bytes-OLD.bytes WHERE id=OLD.bot_id;
  END;
`;

export const botWorkspaceSchema = String.raw`
  ALTER TABLE bots ADD COLUMN workspace_mib INTEGER CHECK(workspace_mib BETWEEN 1 AND 1024);
  ALTER TABLE bot_runs ADD COLUMN work_expires_at INTEGER;
  CREATE INDEX bot_active_workspace_run ON bot_runs(bot_id,caller_id,conversation_id,lease_until)
    WHERE status='running' AND conversation_id IS NOT NULL;
  CREATE TABLE bot_workspaces (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL, conversation_id TEXT NOT NULL, revision TEXT NOT NULL,
    expires_at INTEGER NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>0)
  ) STRICT;
  CREATE INDEX bot_workspace_scope ON bot_workspaces(bot_id,caller_id,conversation_id,expires_at);
  CREATE INDEX bot_workspace_expiry ON bot_workspaces(expires_at);
  CREATE TABLE bot_workspace_entries (
    workspace_id TEXT NOT NULL REFERENCES bot_workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL, sha TEXT, size INTEGER NOT NULL CHECK(size>=0),
    executable INTEGER NOT NULL CHECK(executable IN (0,1)), content BLOB,
    PRIMARY KEY(workspace_id,name),
    CHECK((sha IS NULL AND content IS NULL AND size=0 AND executable=0) OR
          (sha IS NOT NULL AND content IS NOT NULL AND length(content)=size))
  ) STRICT;
  CREATE TRIGGER bot_workspace_usage_insert AFTER INSERT ON bot_workspaces BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.bytes WHERE singleton=1;
  END;
  CREATE TRIGGER bot_workspace_usage_update AFTER UPDATE OF bytes ON bot_workspaces BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.bytes-OLD.bytes WHERE singleton=1;
  END;
  CREATE TRIGGER bot_workspace_usage_delete AFTER DELETE ON bot_workspaces BEGIN
    UPDATE bot_file_usage SET bytes=bytes-OLD.bytes WHERE singleton=1;
  END;
`;

export const botConversationPlanSchema = "ALTER TABLE bot_runs ADD COLUMN due_at INTEGER;";
export const botRetiredRecordSchema = String.raw`
  CREATE INDEX bot_run_versions ON bot_runs(bot_id,digest);
  CREATE INDEX bot_versions_retired ON bot_versions(nominated,superseded_at)
    WHERE nominated=0 OR superseded_at IS NOT NULL;
`;
export const botDataAccessSchema = String.raw`
  ALTER TABLE bots ADD COLUMN data_access TEXT NOT NULL
    DEFAULT '{"directories":[],"extensionData":[]}'
    CHECK(json_valid(data_access));
`;

export const botRetainedStorageSchema = String.raw`
  ALTER TABLE bot_host_storage DROP COLUMN total_mib;
  ALTER TABLE bot_host_storage ADD COLUMN total_mib INTEGER NOT NULL DEFAULT 512 CHECK(total_mib BETWEEN 1 AND 4096);
  ALTER TABLE bots ADD COLUMN retained_mib INTEGER CHECK(retained_mib BETWEEN 1 AND 1024);
  ALTER TABLE bots ADD COLUMN retain_history INTEGER NOT NULL DEFAULT 1 CHECK(retain_history IN (0,1));
  ALTER TABLE bots ADD COLUMN retained_bytes INTEGER NOT NULL DEFAULT 0 CHECK(retained_bytes>=0);
  UPDATE bots SET retained_mib=workspace_mib,retain_history=(prompt_attachment_mib IS NOT 0);

  CREATE TABLE bot_retained_groups (
    kind TEXT NOT NULL CHECK(kind IN ('workspace','history')),
    id TEXT NOT NULL,
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    revision TEXT,
    run_id TEXT REFERENCES bot_runs(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes>0),
    PRIMARY KEY(kind,id),
    CHECK((kind='workspace' AND revision IS NOT NULL AND run_id IS NULL) OR
          (kind='history' AND revision IS NULL AND run_id IS NOT NULL AND id=run_id))
  ) STRICT;
  CREATE INDEX bot_retained_scope ON bot_retained_groups(kind,bot_id,caller_id,conversation_id,expires_at);
  CREATE INDEX bot_retained_expiry ON bot_retained_groups(kind,expires_at,id);
  CREATE INDEX bot_retained_owner ON bot_retained_groups(bot_id);
  CREATE INDEX bot_retained_run ON bot_retained_groups(run_id) WHERE run_id IS NOT NULL;
  CREATE TABLE bot_retained_items (
    kind TEXT NOT NULL, group_id TEXT NOT NULL,
    name TEXT NOT NULL, sha TEXT, size INTEGER NOT NULL CHECK(size>=0),
    executable INTEGER NOT NULL CHECK(executable IN (0,1)), content BLOB,
    PRIMARY KEY(kind,group_id,name),
    FOREIGN KEY(kind,group_id) REFERENCES bot_retained_groups(kind,id) ON DELETE CASCADE,
    CHECK(
      (kind='workspace' AND name<>'' AND (
        (sha IS NULL AND content IS NULL AND size=0 AND executable=0) OR
        (sha IS NOT NULL AND content IS NOT NULL AND length(content)=size)
      )) OR
      (kind='history' AND name='' AND sha IS NULL AND size>0 AND executable=0
        AND content IS NOT NULL AND length(content)=size)
    )
  ) STRICT;

  INSERT INTO bot_retained_groups(kind,id,bot_id,caller_id,conversation_id,revision,expires_at,bytes)
    SELECT 'workspace',id,bot_id,caller_id,conversation_id,revision,expires_at,bytes FROM bot_workspaces;
  INSERT INTO bot_retained_items
    SELECT 'workspace',workspace_id,name,sha,size,executable,content FROM bot_workspace_entries;
  INSERT INTO bot_retained_groups(kind,id,bot_id,caller_id,conversation_id,run_id,expires_at,bytes)
    SELECT 'history',r.id,r.bot_id,r.caller_id,r.conversation_id,r.id,a.expires_at,a.bytes
    FROM bot_prompt_attachments a JOIN bot_runs r ON r.id=a.run_id;
  INSERT INTO bot_retained_items
    SELECT 'history',run_id,'',NULL,bytes,0,CAST(blocks AS BLOB) FROM bot_prompt_attachments;
  DROP TABLE bot_workspace_entries;
  DROP TABLE bot_workspaces;
  DROP TABLE bot_prompt_attachments;
  DROP TABLE bot_prompt_usage;
  ALTER TABLE bots DROP COLUMN workspace_mib;
  ALTER TABLE bots DROP COLUMN prompt_attachment_mib;
  ALTER TABLE bots DROP COLUMN prompt_attachment_bytes;
  ALTER TABLE bot_runs DROP COLUMN work_expires_at;

  UPDATE bots SET retained_bytes=usage.bytes
    FROM (SELECT bot_id,sum(bytes) AS bytes FROM bot_retained_groups GROUP BY bot_id) usage
    WHERE bots.id=usage.bot_id;
  UPDATE bot_file_usage SET bytes=(SELECT coalesce(sum(length(content)),0) FROM bot_run_files)
    +(SELECT coalesce(sum(bytes),0) FROM bot_retained_groups) WHERE singleton=1;
  CREATE TRIGGER bot_retained_insert AFTER INSERT ON bot_retained_groups BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.bytes WHERE singleton=1;
    UPDATE bots SET retained_bytes=retained_bytes+NEW.bytes WHERE id=NEW.bot_id;
  END;
  CREATE TRIGGER bot_retained_update AFTER UPDATE OF bytes ON bot_retained_groups BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.bytes-OLD.bytes WHERE singleton=1;
    UPDATE bots SET retained_bytes=retained_bytes+NEW.bytes-OLD.bytes WHERE id=NEW.bot_id;
  END;
  CREATE TRIGGER bot_retained_delete AFTER DELETE ON bot_retained_groups BEGIN
    UPDATE bot_file_usage SET bytes=bytes-OLD.bytes WHERE singleton=1;
    UPDATE bots SET retained_bytes=retained_bytes-OLD.bytes WHERE id=OLD.bot_id;
  END;
`;

export const botDirectoryStorageSchema = String.raw`
  CREATE TABLE bot_file_garbage(storage_key TEXT PRIMARY KEY) STRICT;
  DROP TRIGGER bot_file_usage_insert;
  DROP TRIGGER bot_file_usage_delete;
  UPDATE bot_file_usage SET bytes=bytes-(SELECT coalesce(sum(length(content)),0) FROM bot_run_files) WHERE singleton=1;
  ALTER TABLE bot_run_files RENAME TO bot_run_files_legacy;
  ALTER TABLE bot_reference_files RENAME TO bot_reference_files_legacy;
  ALTER TABLE bot_retained_items RENAME TO bot_retained_items_legacy;
  ALTER TABLE bot_retained_groups ADD COLUMN storage_key TEXT;
  CREATE UNIQUE INDEX bot_retained_storage_key ON bot_retained_groups(storage_key);
  CREATE TABLE bot_run_files(
    run_id TEXT NOT NULL REFERENCES bot_runs(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('input','output')),
    position INTEGER NOT NULL CHECK(position>=0),
    name TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0), storage_key TEXT NOT NULL,
    PRIMARY KEY(run_id,direction,position)
  ) STRICT;
  CREATE INDEX bot_run_storage_key ON bot_run_files(storage_key);
  CREATE TABLE bot_reference_files(
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0), storage_key TEXT NOT NULL UNIQUE,
    PRIMARY KEY(bot_id,digest)
  ) STRICT;
  CREATE TABLE bot_retained_items (
    kind TEXT NOT NULL, group_id TEXT NOT NULL,
    name TEXT NOT NULL, sha TEXT, size INTEGER NOT NULL CHECK(size>=0),
    executable INTEGER NOT NULL CHECK(executable IN (0,1)),
    PRIMARY KEY(kind,group_id,name),
    FOREIGN KEY(kind,group_id) REFERENCES bot_retained_groups(kind,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TRIGGER bot_file_usage_insert AFTER INSERT ON bot_run_files BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.size WHERE singleton=1;
  END;
  CREATE TRIGGER bot_file_usage_delete AFTER DELETE ON bot_run_files BEGIN
    UPDATE bot_file_usage SET bytes=bytes-OLD.size WHERE singleton=1;
    INSERT OR IGNORE INTO bot_file_garbage VALUES(OLD.storage_key);
  END;
  CREATE TRIGGER bot_reference_storage_retired AFTER DELETE ON bot_reference_files BEGIN
    INSERT OR IGNORE INTO bot_file_garbage VALUES(OLD.storage_key);
  END;
  CREATE TRIGGER bot_group_storage_retired AFTER DELETE ON bot_retained_groups WHEN OLD.storage_key IS NOT NULL BEGIN
    INSERT OR IGNORE INTO bot_file_garbage VALUES(OLD.storage_key);
  END;
  CREATE TRIGGER bot_group_storage_replaced AFTER UPDATE OF storage_key ON bot_retained_groups
    WHEN OLD.storage_key IS NOT NULL AND OLD.storage_key IS NOT NEW.storage_key BEGIN
    INSERT OR IGNORE INTO bot_file_garbage VALUES(OLD.storage_key);
  END;
`;

export const botRunFileGroupsSchema = String.raw`
  CREATE TABLE bot_run_file_groups (
    run_id TEXT NOT NULL REFERENCES bot_runs(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('input','output')),
    storage_key TEXT NOT NULL UNIQUE,
    bytes INTEGER NOT NULL CHECK(bytes>=0),
    input_files TEXT CHECK((direction='input')=(input_files IS NOT NULL) AND
      (input_files IS NULL OR json_type(input_files)='array')),
    PRIMARY KEY(run_id,direction)
  ) STRICT;
  INSERT INTO bot_run_file_groups
    SELECT run_id,direction,storage_key,sum(size),
      CASE WHEN direction='input' THEN
        json_group_array(json_object('index',position,'name',name,'size',size) ORDER BY position) END
    FROM bot_run_files GROUP BY run_id,direction,storage_key;
  -- Older records can have files but no result manifest. Preserve their download names and slots.
  UPDATE bot_runs AS r SET result=json_set(coalesce(r.result,'{}'),'$.files',json((
    SELECT json_group_array(json_object('index',position,'name',name,'size',size) ORDER BY position)
    FROM bot_run_files WHERE run_id=r.id AND direction='output')))
    WHERE coalesce(json_array_length(result,'$.files'),0)=0 AND EXISTS(
      SELECT 1 FROM bot_run_file_groups WHERE run_id=r.id AND direction='output');
  DROP TRIGGER bot_file_usage_insert;
  DROP TRIGGER bot_file_usage_delete;
  DROP TABLE bot_run_files;
  CREATE TRIGGER bot_file_usage_insert AFTER INSERT ON bot_run_file_groups BEGIN
    UPDATE bot_file_usage SET bytes=bytes+NEW.bytes WHERE singleton=1;
  END;
  CREATE TRIGGER bot_file_usage_delete AFTER DELETE ON bot_run_file_groups BEGIN
    UPDATE bot_file_usage SET bytes=bytes-OLD.bytes WHERE singleton=1;
    INSERT OR IGNORE INTO bot_file_garbage VALUES(OLD.storage_key);
  END;
`;

export const botSettlementSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN settlement_retry_at INTEGER;
  ALTER TABLE bot_runs ADD COLUMN settlement_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE bot_runs ADD COLUMN usage_grant TEXT CHECK(usage_grant IN ('owner','purchase','invitation'));
  DROP INDEX bot_runs_pending;
  CREATE INDEX bot_runs_settlement ON bot_runs(coalesce(settlement_retry_at,0),updated_at)
    WHERE usage_pending=1 AND status IN ('completed','failed','cancelled');
`;

export const botConversationLifecycleSchema = String.raw`
  CREATE TABLE bot_conversations (
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    title TEXT NOT NULL, updated_at INTEGER NOT NULL, last_turn INTEGER NOT NULL,
    PRIMARY KEY(bot_id,caller_id,conversation_id)
  ) STRICT;
  CREATE INDEX bot_conversation_recent ON bot_conversations(bot_id,caller_id,last_turn DESC);
  INSERT INTO bot_conversations
    SELECT first.bot_id,first.caller_id,first.conversation_id,substr(coalesce(first.message_text,''),1,120),last.created_at,last.rowid
    FROM (SELECT min(rowid) AS first_turn,max(rowid) AS last_turn FROM bot_runs
      WHERE hidden=0 AND conversation_id IS NOT NULL GROUP BY bot_id,caller_id,conversation_id) t
    JOIN bot_runs first ON first.rowid=t.first_turn JOIN bot_runs last ON last.rowid=t.last_turn;
  CREATE TABLE bot_turn_sequence(singleton INTEGER PRIMARY KEY CHECK(singleton=1), value INTEGER NOT NULL) STRICT;
  INSERT INTO bot_turn_sequence SELECT 1,coalesce(max(rowid),0) FROM bot_runs;
  CREATE TRIGGER bot_conversation_on_run AFTER INSERT ON bot_runs WHEN NEW.conversation_id IS NOT NULL BEGIN
    INSERT INTO bot_conversations VALUES(NEW.bot_id,NEW.caller_id,NEW.conversation_id,
      substr(coalesce(NEW.message_text,''),1,120),NEW.created_at,NEW.rowid)
    ON CONFLICT(bot_id,caller_id,conversation_id) DO UPDATE SET updated_at=excluded.updated_at,last_turn=excluded.last_turn;
  END;
  CREATE TABLE bot_turn_archive (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, caller_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    sequence INTEGER NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL, maximum_units INTEGER,
    status TEXT NOT NULL, result TEXT, error_code TEXT, message_text TEXT, message_attachments TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, outputs_expire_at INTEGER, due_at INTEGER,
    charged_units TEXT, usage_grant TEXT, context_through INTEGER,
    FOREIGN KEY(bot_id,caller_id,conversation_id) REFERENCES bot_conversations(bot_id,caller_id,conversation_id) ON DELETE CASCADE,
    UNIQUE(bot_id,caller_id,request_id)
  ) STRICT;
  CREATE INDEX bot_turn_archive_history ON bot_turn_archive(bot_id,caller_id,conversation_id,sequence DESC);
  CREATE TABLE bot_project_output_saves (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL, run_id TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL,
    PRIMARY KEY(project_id,owner_id,run_id,name)
  ) STRICT;
  CREATE TABLE bot_workspace_exports (
    id TEXT PRIMARY KEY, storage_key TEXT NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX bot_workspace_export_file ON bot_workspace_exports(storage_key,expires_at);
  CREATE VIEW bot_conversation_turns AS
    SELECT id,bot_id,caller_id,conversation_id,rowid AS sequence,request_id,request_hash,maximum_units,
      status,result,error_code,message_text,message_attachments,created_at,updated_at,outputs_expire_at,due_at,
      charged_units,usage_grant,context_through,usage_pending
    FROM bot_runs WHERE hidden=0 AND conversation_id IS NOT NULL
    UNION ALL
    SELECT id,bot_id,caller_id,conversation_id,sequence,request_id,request_hash,maximum_units,
      status,result,error_code,message_text,message_attachments,created_at,updated_at,outputs_expire_at,due_at,
      charged_units,usage_grant,context_through,0 FROM bot_turn_archive;
`;

export const botHostMeteringSchema = String.raw`
  ALTER TABLE bot_runs ADD COLUMN settlement_usage TEXT
    CHECK(settlement_usage IS NULL OR json_type(settlement_usage)='object');
`;

export const botRuntimeRetentionSchema = String.raw`
  ALTER TABLE bot_retained_groups ADD COLUMN workspace_tree TEXT NOT NULL DEFAULT 'work'
    CHECK(workspace_tree='work' OR (workspace_tree='runtime' AND kind='workspace'));
  DROP INDEX bot_retained_scope;
  CREATE INDEX bot_history_scope
    ON bot_retained_groups(bot_id,caller_id,conversation_id,expires_at)
    WHERE kind='history';
  CREATE INDEX bot_workspace_tree_scope
    ON bot_retained_groups(bot_id,caller_id,conversation_id,workspace_tree,expires_at)
    WHERE kind='workspace';
`;

/** Record the last owner's departure in the same transaction, including managed host release. */
export const botPoolRetirementSchema = String.raw`
  CREATE TABLE bot_pool_retirements (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    revision TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER bot_pool_retire AFTER DELETE ON bots
    WHEN NOT EXISTS(SELECT 1 FROM bots WHERE project_id=OLD.project_id)
    AND EXISTS(SELECT 1 FROM projects WHERE id=OLD.project_id)
  BEGIN
    INSERT INTO bot_pool_retirements VALUES(OLD.project_id,lower(hex(randomblob(16))))
      ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision;
  END;
  CREATE TRIGGER bot_pool_reuse AFTER INSERT ON bots BEGIN
    DELETE FROM bot_pool_retirements WHERE project_id=NEW.project_id;
  END;
`;

/** A pending cleanup must outlive the project, including a cascading Bot deletion. */
export const botPoolRetirementPathSchema = String.raw`
  DROP TRIGGER bot_pool_retire;
  DROP TRIGGER bot_pool_reuse;
  ALTER TABLE bot_pool_retirements RENAME TO previous_bot_pool_retirements;
  CREATE TABLE bot_pool_retirements (
    project_id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    revision TEXT NOT NULL
  ) STRICT;
  INSERT INTO bot_pool_retirements
    SELECT r.project_id,p.path,r.revision FROM previous_bot_pool_retirements r
      LEFT JOIN projects p ON p.id=r.project_id;
  DROP TABLE previous_bot_pool_retirements;
  CREATE TRIGGER bot_pool_retire_project BEFORE DELETE ON projects
    WHEN EXISTS(SELECT 1 FROM bots WHERE project_id=OLD.id)
  BEGIN
    INSERT INTO bot_pool_retirements VALUES(OLD.id,OLD.path,lower(hex(randomblob(16))))
      ON CONFLICT(project_id) DO UPDATE SET project_path=excluded.project_path,revision=excluded.revision;
  END;
  CREATE TRIGGER bot_pool_retire AFTER DELETE ON bots
    WHEN NOT EXISTS(SELECT 1 FROM bots WHERE project_id=OLD.project_id)
  BEGIN
    INSERT INTO bot_pool_retirements
      SELECT OLD.project_id,path,lower(hex(randomblob(16))) FROM projects WHERE id=OLD.project_id
      ON CONFLICT(project_id) DO UPDATE SET project_path=excluded.project_path,revision=excluded.revision;
  END;
  CREATE TRIGGER bot_pool_reuse AFTER INSERT ON bots BEGIN
    DELETE FROM bot_pool_retirements WHERE project_id=NEW.project_id;
  END;
`;
