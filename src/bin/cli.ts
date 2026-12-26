#!/usr/bin/env node
import 'reflect-metadata';
import { setTimeout as pause } from 'node:timers/promises';
import { readFileSync } from 'fs';
import {
  getDailyChronicleHandler,
  getChatGptInventoryHandler,
  getChatGptImportHandler,
  getDerivedRecordHandler,
  getTransformationHandler,
  getProvenanceHandler,
  getInterpretHandler,
  getEvaluateHandler,
  getCurrentUnderstandingHandler,
  getChatGptConversationViewHandler,
  getChatGptConversationLocateHandler,
  getObserveHandler,
  getRecallHandler,
  getTurnOriginHandler,
  getTemporalHandler,
  getSearchHandler,
  getSearchCiteHandler,
  getContextPacketHandler,
  getCodexHandler,
  getPersonalHandler,
  getEvidenceBackupHandler,
  buildContainer,
} from '../index';
import {
  DailyChronicleInput,
  DerivedProducerType,
  DerivedReviewState,
  DerivedTransformationType,
  EvidenceSupport,
  PersonalRecognition,
  ProvenanceDirection,
  QueueItem,
  QueueState,
} from '../types';
import { parseProvenanceFrom } from '../utils/provenance-graph.utils';
import { redactCurrentUnderstandingView } from '../utils/current-understanding.utils';
import { redactConversationView } from '../utils/chatgpt-conversation-view.utils';
import { summarizeObserveResults } from '../utils/observe-files.utils';
import {
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_SNIPPET_CHARS,
} from '../utils/lexical-search.utils';
import { parseContextPacketRequestFile } from '../utils/context-packet-request.utils';
import { evidenceBackupFail } from '../utils/evidence-backup.utils';
import {
  resolveChronicleDataDir,
  resolveChronicleGraphsDir,
} from '../utils/chronicle-paths.utils';
import {
  packageRootFromDist,
  readCliVersion,
} from '../utils/cli-version.utils';
import { describeDropped, ClobberCheck } from '../utils/clobber.utils';
import {
  formatQueueSummary,
  queueItemId,
  parseTags,
  prioritizeNext,
} from '../utils/queue.utils';
import { IQueueStore } from '../repositories/queue-store.repository';
import { ICursorRepository } from '../repositories/cursor.repository';
import { CHRONICLE_TOKENS } from '../tokens';

/**
 * Chronicle CLI — two commands:
 *
 *   chronicle backfill   Generate and persist Chronicles for a date range.
 *   chronicle append-session   Append a single agent session to today's Chronicle.
 *   chronicle inventory-chatgpt   Read-only ChatGPT export inventory (PRD-0027).
 *   chronicle import-chatgpt      Persist a stripped source graph (PRD-0027).
 *   chronicle record-derived      Persist a provenance-preserving derived record.
 *   chronicle transform-record    Run a named transformation and persist execution.
 *   chronicle transformation-provenance
 *                                 Walk or compare transformation executions.
 *   chronicle provenance          First-class backward/forward graph walk.
 *   chronicle interpret-source    Machine interpretation with provenance (E4).
 *   chronicle evaluate-derived    Append-only human evaluation of a derived record.
 *   chronicle current-understanding  Read-only view over interpretation history.
 *   chronicle chatgpt-conversation-view  Read-only conversation projection.
 *   chronicle observe-init   Allowlist a file or directory beside a private vault.
 *   chronicle observe        Observe allowlisted files (hash, copy-if-new).
 *   chronicle watch / start  Poll allowlisted scopes once (--once) or until SIGINT.
 *   chronicle chatgpt-conversation-locate  Look up one vendor conversation.
 *   chronicle observe-stop / observe-resume
 *   chronicle forget-scope   V1 scope-only forget of Chronicle-owned copies.
 *   chronicle vault-status / vault-resolve
 *   chronicle search   Lexical scan of vaulted ChatGPT shards and
 *                      primary Cursor session transcripts.
 *   chronicle search-cite  Reopen one vaulted Cursor search citation.
 *   chronicle context-packet   Bounded read-only evidence packet.
 *   chronicle backup           Portable local backup of selected vault evidence.
 *   chronicle restore          Verified restore of a portable backup.
 *   chronicle recover-evidence Original vault bytes for one cited hash.
 *   chronicle version   Print the engine CLI version.
 *
 * Daily Chronicle commands (backfill, append-session) are **deprecated /
 * frozen v0.1**. They remain for historical record. Do not use them for
 * new work. import-chatgpt writes a source graph, not Activity or a
 * Daily Chronicle.
 */

const USAGE = `
Usage:
  chronicle backfill [options]
  chronicle append-session [options]
  chronicle inventory-chatgpt --export <path>
  chronicle import-chatgpt --export <path> --output <dir> [--dry-run]
  chronicle record-derived --output <dir> --source-graph-hash <hex> --type <kind> --producer-type <human|agent> --producer-name <name> --content <text> [--dry-run]
  chronicle transform-record --type <kind> --version <n> --source-graph-hash <hex> --output <dir> --executions <dir> --definitions <dir> --producer-type <human|agent> --producer-name <name> --content <text> [--dry-run]
  chronicle transformation-provenance --derived <id> --output <dir> --executions <dir> --definitions <dir>
  chronicle transformation-provenance --execution <id> --executions <dir> --definitions <dir>
  chronicle transformation-provenance --definition <id> --definitions <dir> --executions <dir>
  chronicle transformation-provenance --source-graph-hash <hex> --executions <dir>
  chronicle transformation-provenance --compare <id> --with <id> --executions <dir>
  chronicle provenance --from <kind>:<id> --direction backward|forward --graphs <dir> --output <dir> --executions <dir> --definitions <dir>
  chronicle interpret-source --type candidate-observation --export <path> --graph <file> --source-graph-hash <hex> --conversation-id <id> --node-id <id> --output <dir> --executions <dir> --definitions <dir> --occurrences <dir> --provider <name> --model <id> [--dry-run]
  chronicle evaluate-derived --derived <id> --evaluator-name <name> [--evidence-support supported|not-supported|uncertain] [--personal-recognition recognized|rejected|uncertain] --evaluations <dir> --output <dir> [--dry-run]
  chronicle current-understanding --output <dir> --evaluations <dir> (--evaluator-name <name> | --perspective all) [--as-of <iso>]
  chronicle chatgpt-conversation-view [--graphs <dir>] [--show-conversation-ids]
  chronicle chatgpt-conversation-locate --conversation-id <id> [--graphs <dir>]
  chronicle observe-init [--data-dir <dir>] --scope <id> --path <file-or-dir>
  chronicle observe [--data-dir <dir>] --scope <id>
  chronicle watch [--data-dir <dir>] [--once]
  chronicle start [--data-dir <dir>] [--once]
  chronicle observe-stop [--data-dir <dir>] [--scope <id>]
  chronicle observe-resume [--data-dir <dir>] [--scope <id>]
  chronicle forget-scope [--data-dir <dir>] --scope <id>
  chronicle vault-status [--data-dir <dir>]
  chronicle vault-resolve [--data-dir <dir>] --hash <hex> --output <file>
  chronicle origin --request <file|->
  chronicle temporal --request <file|->
  chronicle recall --request <file|->
  chronicle search <query> [--data-dir <dir>] [--scope <id>] [--role user|assistant] [--match raw|normalized] [--limit <n>] [--snippet-chars <n>]
  chronicle search-cite --data-dir <dir> --scope <id> --conversation-id <id> --hash <hex> --line <n> --block <n> [--neighbors]
  chronicle codex --request <file|->
  chronicle personal --request <file|->   Private multi-scope capture, search and quote tracing
  chronicle codex-watch --request <file|->
  chronicle context-packet --request <file>
  chronicle backup --data-dir <dir> --output <dir> --scope <id> [--scope <id>] [--hash <hex>]
  chronicle restore --backup <dir> --data-dir <dir>
  chronicle recover-evidence --data-dir <dir> --scope <id> --hash <hex> --output <file>
  chronicle version
  chronicle queue [show] [--repo <path>]
  chronicle queue add "<title>" [--jira KEY] [--prd NNNN/N] [--due DATE] [--repo <path>]
  chronicle queue done "<title-or-id>" [--repo <path>]
  chronicle queue list [--state active|next|inbox|done] [--repo <path>]

Commands:
  backfill            DEPRECATED (frozen v0.1). Generate Daily Chronicles
                      for a date range. Do not use for new work.
  append-session      DEPRECATED (frozen v0.1). Append a Claude Code or
                      Cursor session summary to today's Chronicle.
                      Reads a JSON payload from stdin when --session-id is omitted
                      (Stop hook mode: {"session_id":"...", "cwd":"..."}).
  queue               Manage the personal work queue (PRD-0007).
    show              Print a summary of current queue items (default).
    add <title>       Add a new item to the Inbox.
    done <title|id>   Move an item to Done.
    list              List all items in a state.
  inventory-chatgpt   Read-only inventory of a ChatGPT export directory or
                      zip. Prints JSON. Does not write a Chronicle.
  import-chatgpt      Persist a stripped conversation graph to --output as
                      a content-hash JSON file. Idempotent by archive hash.
                      Does not emit Activity or write a Daily Chronicle.
  record-derived      Persist a derived record (human note, later AI
                      transformation) with source-graph provenance. Does
                      not emit Activity or write a Daily Chronicle.
  transform-record    Run a named registry transformation and persist an
                      immutable execution plus derived output. Does not
                      emit Activity or write a Daily Chronicle.
  transformation-provenance
                      Narrow compatibility helper: single-hop execution
                      walks and compare. Not the general graph API.
  provenance          First-class backward/forward provenance graph walk
                      over source, definition, execution, and derived
                      records. Does not emit Activity.
  interpret-source    Machine interpretation of explicitly cited source
                      nodes under the candidate-observation policy.
                      Resolves private source ephemerally. Does not emit
                      Activity. Output begins unreviewed. Default stdout
                      omits source text and observation statements.
                      --dry-run validates only (no provider, no writes).
  evaluate-derived    Append-only human evaluation of one derived record.
                      Does not mutate the evaluated record. At least one
                      of --evidence-support or --personal-recognition is
                      required. Default stdout omits evaluation note
                      prose. Does not emit Activity. --dry-run validates
                      only (no writes).
  current-understanding
                      Read-only effective event-time view over derived
                      records and evaluations. Not a memory object.
                      --as-of T is history-we-have-now about event-time
                      T, not what Chronicle knew at T. Default stdout
                      redacts conversation/node ids and prose. Does not
                      write or invoke a model.
  chatgpt-conversation-view
                      Read-only conversation-level projection over
                      ChatGPT source-graph snapshots. Rebuildable; not
                      canonical evidence. Default stdout is aggregates
                      only. --show-conversation-ids includes vendor ids.
                      Does not write or invoke a model.
                      --graphs defaults to $CHRONICLE_SOURCE_GRAPH_DIR
                      or <data-dir>/graphs.
  chatgpt-conversation-locate
                      Look up one vendor conversation id across
                      snapshots. Prints graph file paths. Those hashes
                      are not vault objects; vault-resolve needs a
                      receipt content hash. Does not write.
  observe-init        Allowlist a file or directory for V1 raw observe.
                      Does not copy bytes yet. Does not emit Activity.
  observe             Hash and copy-if-new every file under one scope.
                      Default stdout is counts, not paths. Not Activity.
  watch               Poll allowlisted scopes. --once is a single pass.
  start               Same as watch. V1 turn-on command.
  observe-stop / observe-resume
                      Operator STOP for a scope or the whole data-dir.
  forget-scope        Delete Chronicle-owned copies for that scope only.
  vault-status        Counts and scope flags for a private data-dir.
  vault-resolve       Copy one vault object out by content hash.
  search              Read-only lexical scan of vaulted ChatGPT
                      conversation shards and primary Cursor session
                      transcripts (agent-transcripts/<id>/<id>.jsonl).
                      No index, model, or MCP. ChatGPT searches every
                      mapping node with text, including off-current-path
                      siblings. Cursor indexes user/assistant text
                      blocks only. Forgotten scopes are omitted.
                      Stopped scopes remain searchable. --role filters
                      hits (user or assistant). --match raw is the
                      default; normalized is a second inspectable rewrite.
                      Malformed Cursor JSONL is reported on scanComplete.
  origin              Inspect private walk evidence without inferring a device.
  temporal            Compare explicit instants in one time zone (temporal/1).
  recall              Ranked local evidence and exact citation recovery.
                      Requires recall/1 JSON with dataDir, scopes and
                      query, selectors or ref. Use - for stdin. Private
                      JSON on stdout. Exit 2 means partial coverage.
  search-cite         Reopen one previously returned Cursor search hit
                      from the vaulted transcript object. Requires
                      explicit --data-dir, --scope, --conversation-id,
                      --hash, --line, and --block. Does not inherit the
                      live default data-dir. Does not search, does not
                      select the latest snapshot, and does not read the
                      original live file. Returns indexable text only.
                      Forgotten scopes withhold. Rechecks eligibility
                      before emitting text. --line is 1-based; --block
                      is zero-based. --neighbors adds the previous/next
                      indexable block in the same object. Success
                      reports malformedLineCount, partialFinalLine, and
                      scanComplete.
  codex-watch         Repeat a capture request every 5 seconds until STOP,
                      SIGINT or failure. No discovery.
  codex               Explicit Codex v1 JSON capture pass, search or resolve.
                      Requires absolute dataDir and enrolled codex-v1-UUID scope.
                      Use - for stdin. Search and resolve emit private evidence.
  context-packet      Read-only bounded evidence packet over vaulted
                      ChatGPT shards and primary Cursor transcripts.
                      Requires --request JSON with explicit dataDir and
                      scopes. Does not inherit the live default
                      data-dir. No index, model, or identity resolution.
                      Exit 0=ok, 2=partial, 1=else.
  backup              Copy explicitly selected vault objects and
                      observation receipts into a new portable local
                      directory. Requires --data-dir, --output, and
                      --scope. Optional --hash limits objects. Does
                      not inherit the live default data-dir. Does not
                      re-observe live sources, encrypt, or upload.
                      Verifies digest and size. Stdout is counts, not
                      paths or bodies.
  restore             Verify a portable backup and write objects plus
                      original receipt bytes into --data-dir. Never
                      overwrites a conflicting object or receipt.
                      Refuses symlink destinations. Does not re-observe
                      live sources. Restored scopes are stopped and
                      use placeholder locators. Refuses an existing
                      live, forgotten, or unrelated config before
                      writing evidence. A second restore is allowed
                      only when config already matches that stopped
                      synthetic restore, and existing config bytes
                      are left unchanged.
  recover-evidence    Write the original vault bytes for one cited
                      hash in one scope. Provider-neutral. Does not
                      interpret conversation content. Verifies digest
                      and size against the receipt. Requires explicit
                      --data-dir. Never overwrites --output. Refuses
                      symlink destinations. Stdout omits path and body.
  version             Print the engine CLI version (package.json).

Options:
  --repo <path>       Absolute path to your personal Chronicle repo.
                      Falls back to $CHRONICLE_REPO environment variable.
  --project <path>    Absolute path of the project to scope agent sessions
                      (Claude Code + Cursor) to.
                      Falls back to $CHRONICLE_PROJECT or current working directory.
  --git-repo <path>   Git repo to include commits from. Defaults to --project.
  --calendar <path>   Path to an iCalendar (.ics) export to include the day's
                      meetings from. Falls back to $CHRONICLE_CALENDAR.
  --start <date>      Start date (YYYY-MM-DD). Required for backfill.
  --end <date>        End date (YYYY-MM-DD). Defaults to today.
  --dry-run           Print Daily Chronicle Markdown without persisting.
                      For interpret-source: validate only (no provider,
                      no writes).
  --force             Persist even if it would drop activity a prior run captured
                      (bypasses the clobber guard). Use for intentional shrinks.
  --session-id <id>   Session UUID to append (append-session only).
  --jira <KEY>        Attach a Jira key to a new queue item (e.g. PROJ-72).
  --prd <NNNN/N>      Attach a PRD phase reference (e.g. 0007/1).
  --due <YYYY-MM-DD>  Attach a due-date signal to a new queue item.
  --state <state>     Filter queue list by state (active|next|inbox|done).
  --export <path>     ChatGPT export directory or .zip
                      (inventory-chatgpt, import-chatgpt, interpret-source).
  --output <dir>      Directory for import-chatgpt, record-derived, or
                      transform-record derived JSON. Caller-chosen; the
                      engine does not assume a personal Chronicle layout.
                      Falls back to $CHRONICLE_SOURCE_GRAPH_DIR or
                      $CHRONICLE_DERIVED_DIR.
  --executions <dir>  Directory for transformation execution JSON.
                      Falls back to $CHRONICLE_EXECUTION_DIR.
  --definitions <dir> Directory for persisted transformation definitions.
                      Falls back to $CHRONICLE_DEFINITION_DIR.
  --occurrences <dir> Directory for execution-occurrence JSON.
                      Falls back to $CHRONICLE_OCCURRENCE_DIR.
  --graphs <dir>      Directory of source-graph JSON files.
                      Falls back to $CHRONICLE_SOURCE_GRAPH_DIR, then
                      <data-dir>/graphs.
  --show-conversation-ids
                      Include vendor conversation ids on
                      chatgpt-conversation-view stdout. Default omits
                      them so aggregates are safe to paste.
  --from <kind>:<id>  Start of chronicle provenance (derived-record,
                      execution, definition, source-archive,
                      source-conversation, source-node).
  --direction <dir>   backward | forward (chronicle provenance).
  --perspective all   Aggregate current-understanding across observed
                      evaluators. Mutually exclusive with
                      --evaluator-name.
  --as-of <iso>       Effective event-time cutoff for
                      current-understanding. Not known-at-T.
  --data-dir <dir>    Private observe vault + receipts. Defaults to
                      $CHRONICLE_DATA_DIR or
                      ~/.local/share/rosetta/chronicle/default.
                      search-cite, backup, restore, and
                      recover-evidence require an explicit --data-dir.
  --scope <id>        Allowlist scope id. Required for search-cite
                      and recover-evidence. Repeatable on backup.
  --path <file-or-dir>
                      Source to allowlist (observe-init). Directory walks
                      that tree only; escaping symlinks are skipped.
  --hash <hex>        Vault object content hash (vault-resolve,
                      search-cite, recover-evidence). Repeatable on
                      backup to select specific objects.
  --backup <dir>      Portable evidence backup directory (restore).
  --line <n>          1-based Cursor JSONL line (search-cite).
  --block <n>         Zero-based content-block index on that line
                      (search-cite).
  --neighbors         Include previous/next indexable Cursor blocks
                      from the same vault object (search-cite).
  --limit <n>         Max search hits (default 20).
  --snippet-chars <n> Max characters per search snippet (default 240).
  --role <role>       Search hit filter: user or assistant. Not a
                      matcher change. Other vendor roles are omitted.
  --match <mode>      Search matcher: raw (default, literal substring)
                      or normalized (collapse whitespace; strip * _).
                      Punctuation is unchanged. Normalized returns
                      normalizedQuery so the rewrite is visible.
  --request <file>    JSON for temporal, context-packet or recall. Authorizes
                      reading that file only. Not persisted.
  --once              Single watch/start pass; do not poll.
  --source-graph-hash <hex>
                      Archive content hash the derived record cites.
  --source-ref <hex>  Alias for --source-graph-hash.
  --version           As the command (chronicle --version): print the
                      engine CLI version. As a transform-record flag:
                      recipe version (--version <n>, default 1).
  --config <json>     Optional JSON object stored on the execution.
  --derived <id>      Derived-record id for transformation-provenance.
  --execution <id>    Execution id for transformation-provenance.
  --definition <id>   Definition id for transformation-provenance.
  --compare <id>      First execution id to compare.
  --with <id>         Second execution id to compare.
  --conversation-id <id>
                      Vendor conversation id. Required for
                      chatgpt-conversation-locate and search-cite
                      (Cursor session id). Optional on
                      interpret-source.
  --node-id <id>      Optional source-graph node id (repeatable).
  --type <kind>       Derived transformation type (human-note, reflection,
                      summary, insight, decision, activity-candidate,
                      revision, candidate-observation).
  --provider <name>   Model provider identity for interpret-source
                      (execution configuration, not a secret).
  --temperature <n>   Optional sampling temperature for interpret-source.
  --producer-type <human|agent>
                      Who created the derived content.
  --producer-name <name>
                      Producer display name.
  --model <id>        Required when --producer-type is agent.
  --prompt-version <id>
                      Optional prompt/version identity for an agent.
  --content <text>    Human-created derived body (synthetic in tests).
  --content-file <path>
                      Read derived body from a file instead of --content.
  --graph <path>      Source-graph JSON. Optional ref check for
                      record-derived / transform-record; required for
                      interpret-source.
  --confidence <n>    Optional 0..1 confidence.
  --review-state <state>
                      unreviewed | recognized | rejected | corrected |
                      uncertain. Defaults: human=recognized, agent=unreviewed.
  -h, --help          Show this help.

Environment variables:
  CHRONICLE_REPO      Default value for --repo.
  CHRONICLE_PROJECT   Default value for --project.
  CHRONICLE_CALENDAR  Default value for --calendar (path to .ics export).
  CHRONICLE_SOURCE_GRAPH_DIR
                      Default --output for import-chatgpt and --graphs
                      for provenance, chatgpt-conversation-view, and
                      chatgpt-conversation-locate. Falls back to
                      <data-dir>/graphs.
  CHRONICLE_DERIVED_DIR
                      Default --output for record-derived,
                      transform-record, evaluate-derived,
                      current-understanding, and provenance.
  CHRONICLE_EXECUTION_DIR
                      Default --executions for transform-record,
                      transformation-provenance, and provenance.
  CHRONICLE_DEFINITION_DIR
                      Default --definitions for transform-record,
                      transformation-provenance, provenance, and
                      interpret-source.
  CHRONICLE_OCCURRENCE_DIR
                      Default --occurrences for interpret-source.
  CHRONICLE_EVALUATION_DIR
                      Default --evaluations for evaluate-derived,
                      current-understanding, and provenance.
  CHRONICLE_INTERPRET_MODEL_FIXTURE
                      Optional local JSON/text file used as the model
                      body. Wins over a live provider.
  CHRONICLE_DATA_DIR  Default --data-dir for observe and vault commands.
  XAI_API_KEY         Live Responses API key when --provider is xAI.
                      Never persisted.
`.trim();

interface ParsedArgs {
  command: string;
  subcommand?: string;
  repo?: string;
  project?: string;
  gitRepo?: string;
  start?: string;
  end?: string;
  dryRun: boolean;
  sessionId?: string;
  force: boolean;
  calendar?: string;
  // queue-specific
  title?: string;
  jira?: string;
  prd?: string;
  due?: string;
  state?: QueueState;
  exportPath?: string;
  outputDir?: string;
  sourceGraphHash?: string;
  conversationId?: string;
  nodeIds: string[];
  transformationType?: string;
  producerType?: string;
  producerName?: string;
  model?: string;
  promptVersion?: string;
  content?: string;
  contentFile?: string;
  graphPath?: string;
  confidence?: number;
  reviewState?: string;
  executionsDir?: string;
  definitionsDir?: string;
  definitionId?: string;
  transformationVersion?: string;
  configJson?: string;
  derivedId?: string;
  executionId?: string;
  compareId?: string;
  withId?: string;
  graphsDir?: string;
  fromRef?: string;
  direction?: string;
  occurrencesDir?: string;
  provider?: string;
  temperature?: number;
  evaluationsDir?: string;
  evaluatorName?: string;
  evaluatorType?: string;
  evidenceSupport?: string;
  personalRecognition?: string;
  suppliedRecordId?: string;
  precedingEvaluationId?: string;
  evaluatedAt?: string;
  perspective?: string;
  asOf?: string;
  dataDir?: string;
  scopeId?: string;
  sourceFile?: string;
  contentHash?: string;
  once: boolean;
  showConversationIds: boolean;
  query?: string;
  role?: string;
  matchMode?: string;
  limit?: number;
  snippetChars?: number;
  requestFile?: string;
  line?: number;
  block?: number;
  neighbors: boolean;
  backupDir?: string;
  scopeIds: string[];
  contentHashes: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const result: ParsedArgs = {
    command: '',
    dryRun: false,
    force: false,
    nodeIds: [],
    once: false,
    showConversationIds: false,
    neighbors: false,
    scopeIds: [],
    contentHashes: [],
  };

  if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
    console.log(USAGE);
    process.exit(0);
  }

  if (args[0] === '--version' || args[0] === '-V' || args[0] === 'version') {
    console.log(readCliVersion(packageRootFromDist()));
    process.exit(0);
  }

  result.command = args[0];
  if (['recall', 'temporal', 'origin', 'personal'].includes(result.command) && args[1] !== '--help' && args[1] !== '-h') {
    if (args.length !== 3 || args[1] !== '--request' || !args[2]) {
      die(result.command + ' requires --request <file|->');
    }
    result.requestFile = args[2];
    return result;
  }

  // Never let the general parser silently drop a selection or a dry-run flag.
  const evidenceFlags = new Map<string, readonly string[]>([
    ['codex', ['--request']],
    ['codex-watch', ['--request']],
    ['backup', ['--data-dir', '--output', '--scope', '--hash']],
    ['restore', ['--data-dir', '--backup']],
    ['recover-evidence', ['--data-dir', '--output', '--scope', '--hash']],
  ]).get(result.command);
  const seenFlags = new Set<string>();

  let searchArgvCount = 0;
  if (result.command === 'search') {
    const words: string[] = [];
    for (let i = 1; i < args.length; i += 1) {
      const token = args[i];
      if (!token || token.startsWith('-')) break;
      words.push(token);
    }
    searchArgvCount = words.length;
    if (words.length > 0) result.query = words.join(' ');
  }

  // For `queue`, the second positional is the subcommand (show|add|done|list).
  // A bare `chronicle queue` defaults to "show".
  if (result.command === 'queue') {
    const second = args[1];
    if (!second || second.startsWith('-')) {
      result.subcommand = 'show';
    } else if (['show', 'add', 'done', 'list'].includes(second)) {
      result.subcommand = second;
      // For add/done the title immediately follows the subcommand if it's not a flag.
      if (
        (second === 'add' || second === 'done') &&
        args[2] &&
        !args[2].startsWith('-')
      ) {
        result.title = args[2];
      }
    } else {
      // Bare string after `queue` without a subcommand keyword → treat as `show`
      result.subcommand = 'show';
    }
  }

  const startIdx =
    result.command === 'queue' && result.title
      ? 3
      : result.command === 'search' && result.query
        ? 1 + searchArgvCount
        : 1;
  for (let i = startIdx; i < args.length; i++) {
    const flag = args[i];
    if (evidenceFlags !== undefined && flag !== '-h' && flag !== '--help') {
      if (!evidenceFlags.includes(flag)) die('unsupported evidence option');
      const repeatable =
        result.command === 'backup' &&
        (flag === '--scope' || flag === '--hash');
      if (!repeatable && seenFlags.has(flag)) die(`duplicate ${flag}`);
      seenFlags.add(flag);
      const value = args[i + 1]?.trim();
      if (
        value === undefined ||
        value.length === 0 ||
        (value.startsWith('-') &&
          !(result.command.startsWith('codex') && value === '-'))
      ) {
        die(`${flag} requires a value`);
      }
    }
    switch (args[i]) {
      case '--repo':
        result.repo = args[++i];
        break;
      case '--project':
        result.project = args[++i];
        break;
      case '--git-repo':
        result.gitRepo = args[++i];
        break;
      case '--start':
        result.start = args[++i];
        break;
      case '--end':
        result.end = args[++i];
        break;
      case '--session-id':
        result.sessionId = args[++i];
        break;
      case '--dry-run':
        result.dryRun = true;
        break;
      case '--force':
        result.force = true;
        break;
      case '--calendar':
        result.calendar = args[++i];
        break;
      case '--jira':
        result.jira = args[++i];
        break;
      case '--prd':
        result.prd = args[++i];
        break;
      case '--due':
        result.due = args[++i];
        break;
      case '--state':
        result.state = args[++i] as QueueState;
        break;
      case '--export':
        result.exportPath = args[++i];
        break;
      case '--output':
        result.outputDir = args[++i];
        break;
      case '--source-graph-hash':
      case '--source-ref':
        result.sourceGraphHash = args[++i];
        break;
      case '--executions':
        result.executionsDir = args[++i];
        break;
      case '--definitions':
        result.definitionsDir = args[++i];
        break;
      case '--occurrences':
        result.occurrencesDir = args[++i];
        break;
      case '--graphs':
        result.graphsDir = args[++i];
        break;
      case '--from':
        result.fromRef = args[++i];
        break;
      case '--direction':
        result.direction = args[++i];
        break;
      case '--definition':
        result.definitionId = args[++i];
        break;
      case '--version':
        result.transformationVersion = args[++i];
        break;
      case '--config':
        result.configJson = args[++i];
        break;
      case '--derived':
        result.derivedId = args[++i];
        break;
      case '--execution':
        result.executionId = args[++i];
        break;
      case '--compare':
        result.compareId = args[++i];
        break;
      case '--with':
        result.withId = args[++i];
        break;
      case '--conversation-id':
        result.conversationId = args[++i];
        break;
      case '--node-id':
        result.nodeIds.push(args[++i]);
        break;
      case '--type':
        result.transformationType = args[++i];
        break;
      case '--producer-type':
        result.producerType = args[++i];
        break;
      case '--producer-name':
        result.producerName = args[++i];
        break;
      case '--model':
        result.model = args[++i];
        break;
      case '--provider':
        result.provider = args[++i];
        break;
      case '--temperature':
        result.temperature = Number(args[++i]);
        break;
      case '--prompt-version':
        result.promptVersion = args[++i];
        break;
      case '--content':
        result.content = args[++i];
        break;
      case '--content-file':
        result.contentFile = args[++i];
        break;
      case '--graph':
        result.graphPath = args[++i];
        break;
      case '--confidence':
        result.confidence = Number(args[++i]);
        break;
      case '--review-state':
        result.reviewState = args[++i];
        break;
      case '--evaluations':
        result.evaluationsDir = args[++i];
        break;
      case '--evaluator-name':
        result.evaluatorName = args[++i];
        break;
      case '--evaluator-type':
        result.evaluatorType = args[++i];
        break;
      case '--evidence-support':
        result.evidenceSupport = args[++i];
        break;
      case '--personal-recognition':
        result.personalRecognition = args[++i];
        break;
      case '--note':
        result.content = args[++i];
        break;
      case '--supplied-record':
        result.suppliedRecordId = args[++i];
        break;
      case '--preceding-evaluation':
        result.precedingEvaluationId = args[++i];
        break;
      case '--evaluated-at':
        result.evaluatedAt = args[++i];
        break;
      case '--perspective':
        result.perspective = args[++i];
        break;
      case '--as-of':
        result.asOf = args[++i];
        break;
      case '--data-dir':
        result.dataDir = args[++i];
        break;
      case '--scope':
        result.scopeId = args[++i];
        if (result.scopeId !== undefined) result.scopeIds.push(result.scopeId);
        break;
      case '--backup':
        result.backupDir = args[++i];
        break;
      case '--path':
        result.sourceFile = args[++i];
        break;
      case '--request':
        result.requestFile = args[++i];
        break;
      case '--hash':
        result.contentHash = args[++i];
        if (result.contentHash !== undefined)
          result.contentHashes.push(result.contentHash);
        break;
      case '--line':
        result.line = Number(args[++i]);
        break;
      case '--block':
        result.block = Number(args[++i]);
        break;
      case '--neighbors':
        result.neighbors = true;
        break;
      case '--limit':
        result.limit = Number(args[++i]);
        break;
      case '--snippet-chars':
        result.snippetChars = Number(args[++i]);
        break;
      case '--role':
        result.role = args[++i];
        break;
      case '--match':
        result.matchMode = args[++i];
        break;
      case '--once':
        result.once = true;
        break;
      case '--show-conversation-ids':
        result.showConversationIds = true;
        break;
      case '-h':
      case '--help':
        console.log(USAGE);
        process.exit(0);
    }
  }

  return result;
}

function today(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Resolve the git scope for a run. An explicit `--git-repo` means single-repo
 * mode; otherwise the workspace root drives discovery of every repo underneath
 * it (mirroring how agent sessions are captured from the root).
 */
function gitScope(
  gitRepo: string | undefined,
  project: string,
): { gitRepoPath: string; workspaceRoot?: string } {
  return gitRepo
    ? { gitRepoPath: gitRepo }
    : { gitRepoPath: '', workspaceRoot: project };
}

function die(msg: string): never {
  console.error(`chronicle: ${msg}`);
  process.exit(1);
}

/** Report a clobber-guard block for one day: what would have been dropped. */
function reportClobber(date: string, clobber: ClobberCheck): void {
  console.error(
    `  ⚠ ${date} — SKIPPED: would drop ${clobber.dropped.length} activit${
      clobber.dropped.length === 1 ? 'y' : 'ies'
    } a prior run captured:`,
  );
  for (const a of clobber.dropped) {
    console.error(`      ${describeDropped(a)}`);
  }
}

async function runBackfill(args: ParsedArgs): Promise<void> {
  const repo = args.repo ?? process.env['CHRONICLE_REPO'];
  const project =
    args.project ?? process.env['CHRONICLE_PROJECT'] ?? process.cwd();
  const calendar = args.calendar ?? process.env['CHRONICLE_CALENDAR'];
  const start = args.start;
  const end = args.end ?? today();

  if (!start) die('--start <date> is required for backfill');
  if (!repo && !args.dryRun)
    die('--repo <path> (or $CHRONICLE_REPO) is required');

  // Enumerate every date in [start, end]
  const dates = enumerateDates(start, end);
  console.error(
    `chronicle backfill: ${dates.length} day(s) from ${start} to ${end}`,
  );

  const handler = getDailyChronicleHandler();
  let blocked = 0;

  for (const date of dates) {
    const input: DailyChronicleInput = {
      window: { start: date, end: date },
      // Explicit --git-repo → single repo; otherwise discover every repo under
      // the workspace root (mirrors how agent sessions are captured from root).
      ...gitScope(args.gitRepo, project),
      jiraTicketKeys: [],
      claudeCodeProjectPath: project,
      cursorProjectPath: project,
      force: args.force,
      // Range runs skip quiet days — never commit empty Chronicles for
      // weekends or vacations.
      skipEmpty: true,
      ...(calendar ? { calendarIcsPath: calendar } : {}),
      ...(repo && !args.dryRun ? { outputRepoPath: repo } : {}),
    };

    const result = await handler.handle(input);

    if (args.dryRun) {
      console.log(`\n${'─'.repeat(60)}`);
      console.log(`# ${date}`);
      console.log(`${'─'.repeat(60)}`);
      console.log(result.chronicle.markdown);
    } else if (result.clobberPrevented) {
      blocked++;
      reportClobber(date, result.clobberPrevented);
    } else if (result.skippedEmpty) {
      console.error(`  · ${date} (no activity — skipped)`);
    } else {
      const p = result.persisted;
      if (p?.committed) {
        console.error(`  ✓ ${date} → ${p.path} (committed)`);
      } else if (p) {
        console.error(
          `  ~ ${date} → ${p.path} (written, not committed — already up to date?)`,
        );
      } else {
        console.error(`  ✗ ${date} (failed to persist)`);
      }
    }
  }

  if (blocked > 0) {
    die(
      `${blocked} day(s) skipped to avoid dropping prior activity. ` +
        `Re-run with the correct --project scope, or pass --force to overwrite.`,
    );
  }
}

async function runAppendSession(args: ParsedArgs): Promise<void> {
  const repo = args.repo ?? process.env['CHRONICLE_REPO'];
  let project = args.project ?? process.env['CHRONICLE_PROJECT'];
  let sessionId = args.sessionId;
  let sourceHint: string | undefined;

  // Stop hook mode: read JSON payload from stdin when session-id not provided.
  if (!sessionId) {
    const payload = await readStdin();
    if (!payload.trim())
      die(
        '--session-id is required, or pipe a JSON payload from the Stop hook',
      );
    let hookData: Record<string, string>;
    try {
      hookData = JSON.parse(payload);
    } catch {
      die(`could not parse stdin as JSON: ${payload.slice(0, 100)}`);
    }
    sessionId = hookData['session_id'];
    sourceHint = hookData['source'];
    // cwd from the hook payload scopes the project if not set explicitly.
    if (!project && hookData['cwd']) {
      project = hookData['cwd'];
    }
  }

  if (!sessionId) die('could not determine session_id');
  if (!repo && !args.dryRun)
    die('--repo <path> (or $CHRONICLE_REPO) is required');

  project = project ?? process.cwd();

  // Cursor sessions are attributed to their creation day, so a stop event for
  // a session whose later turns crossed midnight must regenerate that day, not
  // today. Claude sessions anchor to in-window user records, so today's window
  // already captures them correctly.
  let date = today();
  if (sourceHint === 'cursor') {
    const cursorRepo = buildContainer().get<ICursorRepository>(
      CHRONICLE_TOKENS.CursorRepository,
    );
    const sessionDate = await cursorRepo.findSessionDate(sessionId);
    if (sessionDate) date = sessionDate;
  }

  const calendar = args.calendar ?? process.env['CHRONICLE_CALENDAR'];

  const input: DailyChronicleInput = {
    window: { start: date, end: date },
    ...gitScope(args.gitRepo, project),
    jiraTicketKeys: [],
    claudeCodeProjectPath: project,
    cursorProjectPath: project,
    force: args.force,
    ...(calendar ? { calendarIcsPath: calendar } : {}),
    ...(repo && !args.dryRun ? { outputRepoPath: repo } : {}),
  };

  const handler = getDailyChronicleHandler();
  const result = await handler.handle(input);

  if (args.dryRun) {
    console.log(result.chronicle.markdown);
  } else if (result.clobberPrevented) {
    // Live-capture path (often Stop-hook driven): the guard warns rather than
    // hard-failing, since a hook can neither prompt nor act on an exit code.
    reportClobber(date, result.clobberPrevented);
    console.error(
      `chronicle: session ${sessionId.slice(0, 8)} not persisted — would drop prior activity. ` +
        `Re-run with the correct --project scope, or --force to overwrite.`,
    );
  } else {
    const p = result.persisted;
    if (p?.committed) {
      console.error(
        `chronicle: appended session ${sessionId.slice(0, 8)} → ${p.path}`,
      );
    } else if (p) {
      console.error(
        `chronicle: session ${sessionId.slice(0, 8)} already recorded (${p.path})`,
      );
    } else {
      console.error(
        `chronicle: session ${sessionId.slice(0, 8)} — no repo to persist to`,
      );
    }
  }
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    // Non-TTY stdin that never sends EOF (e.g. no piped input) — resolve empty after 100ms.
    if (process.stdin.isTTY) resolve('');
  });
}

/** Return all ISO dates in [start, end] inclusive. */
function enumerateDates(start: string, end: string): string[] {
  const dates: string[] = [];
  // Parse as UTC noon to avoid DST edge cases on date arithmetic.
  let cursor = new Date(`${start}T12:00:00Z`);
  const last = new Date(`${end}T12:00:00Z`);
  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 86_400_000);
  }
  return dates;
}

async function runQueue(args: ParsedArgs): Promise<void> {
  const repo = args.repo ?? process.env['CHRONICLE_REPO'];
  if (!repo)
    die('--repo <path> (or $CHRONICLE_REPO) is required for queue commands');

  const container = buildContainer();
  const store = container.get<IQueueStore>(CHRONICLE_TOKENS.QueueStore);
  const sub = args.subcommand ?? 'show';

  switch (sub) {
    case 'show': {
      const items = await store.read(repo);
      const todayDate = today();
      console.log(formatQueueSummary(items, todayDate));
      break;
    }

    case 'add': {
      const title = args.title;
      if (!title) die('chronicle queue add: title is required');
      const refs = [];
      const signals = [];
      if (args.jira) refs.push({ type: 'jira' as const, key: args.jira });
      if (args.prd) refs.push({ type: 'prd' as const, key: args.prd });
      if (args.due) signals.push({ type: 'due' as const, value: args.due });

      const stableKey = refs.find(
        (r) => r.type === 'jira' || r.type === 'prd',
      )?.key;
      const id = stableKey ? queueItemId(stableKey) : queueItemId(title);
      const item: QueueItem = {
        id,
        title,
        state: 'inbox',
        refs,
        signals,
        addedAt: new Date().toISOString(),
      };
      await store.append(repo, item);
      console.log(`Added to Inbox: ${title}`);
      break;
    }

    case 'done': {
      const titleOrId = args.title;
      if (!titleOrId) die('chronicle queue done: title or id is required');
      const items = await store.read(repo);
      const targetId =
        titleOrId.length === 12 && /^[0-9a-f]+$/.test(titleOrId)
          ? titleOrId
          : queueItemId(titleOrId);
      const idx = items.findIndex(
        (i) => i.id === targetId || i.title === titleOrId,
      );
      if (idx === -1)
        die(`chronicle queue done: no item matching "${titleOrId}"`);
      const updated: QueueItem[] = items.map((item, i) =>
        i === idx
          ? {
              ...item,
              state: 'done' as const,
              closedAt: new Date().toISOString(),
            }
          : item,
      );
      await store.write(repo, updated);
      console.log(`Done: ${items[idx].title}`);
      break;
    }

    case 'list': {
      const items = await store.read(repo);
      const filtered = args.state
        ? items.filter((i) => i.state === args.state)
        : items;
      const todayDate = today();
      const ordered =
        args.state === 'next' || !args.state
          ? [
              ...filtered.filter((i) => i.state === 'active'),
              ...prioritizeNext(filtered, todayDate),
              ...filtered.filter((i) => i.state === 'inbox'),
              ...filtered.filter((i) => i.state === 'done'),
            ]
          : filtered;
      if (ordered.length === 0) {
        console.log('No items.');
        break;
      }
      for (const item of ordered) {
        const dueSignal = item.signals.find((s) => s.type === 'due');
        const blockedSignal = item.signals.find((s) => s.type === 'blocked');
        const primaryRef = item.refs.find(
          (r) => r.type === 'jira' || r.type === 'prd',
        );
        const check = item.state === 'done' ? 'x' : ' ';
        const tags = [
          primaryRef ? `[${primaryRef.type}:${primaryRef.key}]` : '',
          dueSignal ? `[due:${dueSignal.value}]` : '',
          blockedSignal ? `[blocked:${blockedSignal.value}]` : '',
        ]
          .filter(Boolean)
          .join(' ');
        console.log(`- [${check}] ${item.title}${tags ? '  ' + tags : ''}`);
      }
      break;
    }

    default:
      die(`chronicle queue: unknown subcommand '${sub}'`);
  }
}

async function runInventoryChatgpt(args: ParsedArgs): Promise<void> {
  const exportPath = args.exportPath;
  if (!exportPath) die('--export <path> is required for inventory-chatgpt');
  const handler = getChatGptInventoryHandler();
  const inventory = await handler.handle({ exportPath });
  console.log(JSON.stringify(inventory, null, 2));
  if (inventory.status !== 'ok') process.exit(1);
}

async function runImportChatgpt(args: ParsedArgs): Promise<void> {
  const exportPath = args.exportPath;
  if (!exportPath) die('--export <path> is required for import-chatgpt');
  const outputDir = args.outputDir ?? process.env['CHRONICLE_SOURCE_GRAPH_DIR'];
  if (!outputDir)
    die(
      '--output <dir> (or $CHRONICLE_SOURCE_GRAPH_DIR) is required for import-chatgpt',
    );
  const handler = getChatGptImportHandler();
  const result = await handler.handle({
    exportPath,
    outputDir,
    dryRun: args.dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'missing' || result.status === 'invalid') {
    process.exit(1);
  }
}

async function runRecordDerived(args: ParsedArgs): Promise<void> {
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir)
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for record-derived',
    );
  if (!args.sourceGraphHash)
    die('--source-graph-hash is required for record-derived');
  if (!args.transformationType) die('--type is required for record-derived');
  if (!args.producerType) die('--producer-type is required for record-derived');
  if (!args.producerName) die('--producer-name is required for record-derived');
  let content = args.content;
  if (args.contentFile) {
    content = readFileSync(args.contentFile, 'utf-8');
  }
  if (content == null) die('--content or --content-file is required');
  const handler = getDerivedRecordHandler();
  const result = await handler.handle({
    outputDir,
    sourceGraphHash: args.sourceGraphHash,
    conversationId: args.conversationId,
    nodeIds: args.nodeIds,
    transformationType: args.transformationType as DerivedTransformationType,
    createdBy: {
      type: args.producerType as DerivedProducerType,
      name: args.producerName,
      ...(args.model ? { model: args.model } : {}),
      ...(args.promptVersion ? { promptVersion: args.promptVersion } : {}),
    },
    content,
    ...(args.confidence != null && !Number.isNaN(args.confidence)
      ? { confidence: args.confidence }
      : {}),
    ...(args.reviewState
      ? { reviewState: args.reviewState as DerivedReviewState }
      : {}),
    graphPath: args.graphPath,
    dryRun: args.dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'invalid') process.exit(1);
}

async function runTransformRecord(args: ParsedArgs): Promise<void> {
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir)
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for transform-record',
    );
  const executionsDir =
    args.executionsDir ?? process.env['CHRONICLE_EXECUTION_DIR'];
  if (!executionsDir)
    die(
      '--executions <dir> (or $CHRONICLE_EXECUTION_DIR) is required for transform-record',
    );
  const definitionsDir =
    args.definitionsDir ?? process.env['CHRONICLE_DEFINITION_DIR'];
  if (!definitionsDir)
    die(
      '--definitions <dir> (or $CHRONICLE_DEFINITION_DIR) is required for transform-record',
    );
  if (!args.sourceGraphHash)
    die(
      '--source-graph-hash (or --source-ref) is required for transform-record',
    );
  if (!args.transformationType) die('--type is required for transform-record');
  if (!args.producerType)
    die('--producer-type is required for transform-record');
  if (!args.producerName)
    die('--producer-name is required for transform-record');
  let content = args.content;
  if (args.contentFile) {
    content = readFileSync(args.contentFile, 'utf-8');
  }
  if (content == null) die('--content or --content-file is required');
  let configuration: Record<string, unknown> | undefined;
  if (args.configJson) {
    try {
      const parsed: unknown = JSON.parse(args.configJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        die('--config must be a JSON object');
      }
      configuration = parsed as Record<string, unknown>;
    } catch {
      die('--config must be valid JSON');
    }
  }
  const handler = getTransformationHandler();
  const result = await handler.handle({
    outputDir,
    executionsDir,
    definitionsDir,
    sourceGraphHash: args.sourceGraphHash,
    conversationId: args.conversationId,
    nodeIds: args.nodeIds,
    transformationType: args.transformationType as DerivedTransformationType,
    transformationVersion: args.transformationVersion ?? '1',
    createdBy: {
      type: args.producerType as DerivedProducerType,
      name: args.producerName,
      ...(args.model ? { model: args.model } : {}),
      ...(args.promptVersion ? { promptVersion: args.promptVersion } : {}),
    },
    content,
    ...(configuration ? { configuration } : {}),
    ...(args.confidence != null && !Number.isNaN(args.confidence)
      ? { confidence: args.confidence }
      : {}),
    ...(args.reviewState
      ? { reviewState: args.reviewState as DerivedReviewState }
      : {}),
    graphPath: args.graphPath,
    dryRun: args.dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'invalid') process.exit(1);
}

async function runTransformationProvenance(args: ParsedArgs): Promise<void> {
  const executionsDir =
    args.executionsDir ?? process.env['CHRONICLE_EXECUTION_DIR'];
  if (!executionsDir)
    die(
      '--executions <dir> (or $CHRONICLE_EXECUTION_DIR) is required for transformation-provenance',
    );
  const definitionsDir =
    args.definitionsDir ?? process.env['CHRONICLE_DEFINITION_DIR'];
  const needsDefinitions = Boolean(
    args.derivedId || args.executionId || args.definitionId,
  );
  if (needsDefinitions && !definitionsDir) {
    die(
      '--definitions <dir> (or $CHRONICLE_DEFINITION_DIR) is required when walking from --derived, --execution, or --definition',
    );
  }
  const handler = getTransformationHandler();
  const result = await handler.provenance({
    executionsDir,
    definitionsDir,
    outputDir: args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'],
    derivedId: args.derivedId,
    executionId: args.executionId,
    definitionId: args.definitionId,
    sourceGraphHash: args.sourceGraphHash,
    compareId: args.compareId,
    withId: args.withId,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'ok') process.exit(1);
}

async function runProvenance(args: ParsedArgs): Promise<void> {
  if (!args.fromRef) die('--from <kind>:<id> is required for provenance');
  if (args.direction !== 'backward' && args.direction !== 'forward') {
    die('--direction backward|forward is required for provenance');
  }
  const parsed = parseProvenanceFrom(args.fromRef);
  if (!parsed.ref) die(parsed.error ?? 'from-unparseable');
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir)
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for provenance',
    );
  const executionsDir =
    args.executionsDir ?? process.env['CHRONICLE_EXECUTION_DIR'];
  if (!executionsDir)
    die(
      '--executions <dir> (or $CHRONICLE_EXECUTION_DIR) is required for provenance',
    );
  const definitionsDir =
    args.definitionsDir ?? process.env['CHRONICLE_DEFINITION_DIR'];
  if (!definitionsDir)
    die(
      '--definitions <dir> (or $CHRONICLE_DEFINITION_DIR) is required for provenance',
    );
  const graphsDir = args.graphsDir ?? process.env['CHRONICLE_SOURCE_GRAPH_DIR'];
  if (!graphsDir)
    die(
      '--graphs <dir> (or $CHRONICLE_SOURCE_GRAPH_DIR) is required for provenance',
    );
  const evaluationsDir =
    args.evaluationsDir ?? process.env['CHRONICLE_EVALUATION_DIR'];
  if (parsed.ref.kind === 'evaluation' && !evaluationsDir) {
    die(
      '--evaluations <dir> (or $CHRONICLE_EVALUATION_DIR) is required when --from is evaluation:',
    );
  }
  const handler = getProvenanceHandler();
  const result = await handler.handle({
    start: parsed.ref,
    direction: args.direction as ProvenanceDirection,
    graphsDir,
    outputDir,
    executionsDir,
    definitionsDir,
    ...(evaluationsDir ? { evaluationsDir } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'invalid' || result.status === 'not-found') {
    process.exit(1);
  }
}

async function runInterpretSource(args: ParsedArgs): Promise<void> {
  if (args.reviewState) {
    die(
      'interpret-source does not accept --review-state; output is unreviewed',
    );
  }
  if (args.content != null || args.contentFile) {
    die(
      'interpret-source does not accept --content; the model produces output',
    );
  }
  const type = args.transformationType ?? 'candidate-observation';
  if (type !== 'candidate-observation') {
    die('interpret-source requires --type candidate-observation');
  }
  if (!args.exportPath) die('--export <path> is required for interpret-source');
  if (!args.graphPath) die('--graph <path> is required for interpret-source');
  if (!args.sourceGraphHash) {
    die('--source-graph-hash is required for interpret-source');
  }
  if (!args.conversationId) {
    die('--conversation-id is required for interpret-source');
  }
  if (args.nodeIds.length === 0) {
    die('--node-id is required for interpret-source (repeatable)');
  }
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir) {
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for interpret-source',
    );
  }
  const executionsDir =
    args.executionsDir ?? process.env['CHRONICLE_EXECUTION_DIR'];
  if (!executionsDir) {
    die(
      '--executions <dir> (or $CHRONICLE_EXECUTION_DIR) is required for interpret-source',
    );
  }
  const definitionsDir =
    args.definitionsDir ?? process.env['CHRONICLE_DEFINITION_DIR'];
  if (!definitionsDir) {
    die(
      '--definitions <dir> (or $CHRONICLE_DEFINITION_DIR) is required for interpret-source',
    );
  }
  const occurrencesDir =
    args.occurrencesDir ?? process.env['CHRONICLE_OCCURRENCE_DIR'];
  if (!occurrencesDir) {
    die(
      '--occurrences <dir> (or $CHRONICLE_OCCURRENCE_DIR) is required for interpret-source',
    );
  }
  if (!args.provider) die('--provider is required for interpret-source');
  if (!args.model) die('--model is required for interpret-source');
  if (
    args.temperature != null &&
    (Number.isNaN(args.temperature) ||
      args.temperature < 0 ||
      args.temperature > 2)
  ) {
    die('--temperature must be a number between 0 and 2');
  }
  const handler = getInterpretHandler();
  const result = await handler.handle({
    exportPath: args.exportPath,
    graphPath: args.graphPath,
    sourceGraphHash: args.sourceGraphHash,
    conversationId: args.conversationId,
    nodeIds: args.nodeIds,
    outputDir,
    executionsDir,
    definitionsDir,
    occurrencesDir,
    provider: args.provider,
    model: args.model,
    ...(args.temperature != null ? { temperature: args.temperature } : {}),
    dryRun: args.dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
  if (
    result.status !== 'recorded' &&
    result.status !== 'already-present' &&
    result.status !== 'dry-run'
  ) {
    process.exit(1);
  }
}

async function runEvaluateDerived(args: ParsedArgs): Promise<void> {
  if (args.evaluatorType && args.evaluatorType !== 'human') {
    die('evaluate-derived accepts human evaluators only');
  }
  if (!args.derivedId) {
    die('--derived <id> is required for evaluate-derived');
  }
  if (!args.evaluatorName) {
    die('--evaluator-name <name> is required for evaluate-derived');
  }
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir) {
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for evaluate-derived',
    );
  }
  const evaluationsDir =
    args.evaluationsDir ?? process.env['CHRONICLE_EVALUATION_DIR'];
  if (!evaluationsDir) {
    die(
      '--evaluations <dir> (or $CHRONICLE_EVALUATION_DIR) is required for evaluate-derived',
    );
  }
  const handler = getEvaluateHandler();
  const result = await handler.handle({
    outputDir,
    evaluationsDir,
    evaluatedRecordId: args.derivedId,
    evaluatorName: args.evaluatorName,
    ...(args.evidenceSupport
      ? { evidenceSupport: args.evidenceSupport as EvidenceSupport }
      : {}),
    ...(args.personalRecognition
      ? {
          personalRecognition: args.personalRecognition as PersonalRecognition,
        }
      : {}),
    ...(args.content ? { note: args.content } : {}),
    ...(args.suppliedRecordId
      ? { suppliedRecordId: args.suppliedRecordId }
      : {}),
    ...(args.precedingEvaluationId
      ? { precedingEvaluationId: args.precedingEvaluationId }
      : {}),
    ...(args.evaluatedAt ? { evaluatedAt: args.evaluatedAt } : {}),
    dryRun: args.dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
  if (
    result.status !== 'recorded' &&
    result.status !== 'already-present' &&
    result.status !== 'dry-run'
  ) {
    process.exit(1);
  }
}

async function runCurrentUnderstanding(args: ParsedArgs): Promise<void> {
  if (args.perspective && args.perspective !== 'all') {
    die('--perspective must be all');
  }
  if (Boolean(args.evaluatorName) === Boolean(args.perspective === 'all')) {
    die(
      'current-understanding requires exactly one of --evaluator-name or --perspective all',
    );
  }
  const outputDir = args.outputDir ?? process.env['CHRONICLE_DERIVED_DIR'];
  if (!outputDir) {
    die(
      '--output <dir> (or $CHRONICLE_DERIVED_DIR) is required for current-understanding',
    );
  }
  const evaluationsDir =
    args.evaluationsDir ?? process.env['CHRONICLE_EVALUATION_DIR'];
  if (!evaluationsDir) {
    die(
      '--evaluations <dir> (or $CHRONICLE_EVALUATION_DIR) is required for current-understanding',
    );
  }
  const handler = getCurrentUnderstandingHandler();
  const result = await handler.handle({
    outputDir,
    evaluationsDir,
    ...(args.evaluatorName ? { evaluatorName: args.evaluatorName } : {}),
    ...(args.perspective === 'all' ? { perspectiveAll: true } : {}),
    ...(args.asOf ? { asOf: args.asOf } : {}),
  });
  console.log(JSON.stringify(redactCurrentUnderstandingView(result), null, 2));
  if (result.status === 'invalid' || result.status === 'not-found') {
    process.exit(1);
  }
}

async function runChatGptConversationView(args: ParsedArgs): Promise<void> {
  const graphsDir = resolveChronicleGraphsDir(args.graphsDir);
  const handler = getChatGptConversationViewHandler();
  const result = await handler.handle({ graphsDir });
  const printed = args.showConversationIds
    ? result
    : redactConversationView(result);
  console.log(JSON.stringify(printed, null, 2));
  if (result.status === 'invalid' || result.status === 'not-found') {
    process.exit(1);
  }
}

async function runChatGptConversationLocate(args: ParsedArgs): Promise<void> {
  if (!args.conversationId) {
    die('--conversation-id <id> is required for chatgpt-conversation-locate');
  }
  const graphsDir = resolveChronicleGraphsDir(args.graphsDir);
  const handler = getChatGptConversationLocateHandler();
  const result = await handler.handle({
    graphsDir,
    sourceId: args.conversationId,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'invalid' || result.status === 'not-found') {
    process.exit(1);
  }
}

async function runObserve(args: ParsedArgs): Promise<void> {
  if (args.scopeId?.startsWith('codex-v1-') && !args.dataDir)
    die('Codex requires --data-dir');
  const dataDir = resolveChronicleDataDir(args.dataDir);
  const handler = getObserveHandler();
  const cmd = args.command;
  if (cmd === 'observe-init') {
    if (!args.scopeId) die('--scope <id> is required for observe-init');
    if (!args.sourceFile)
      die('--path <file-or-dir> is required for observe-init');
    const result = await handler.handle({
      op: 'init',
      dataDir,
      scopeId: args.scopeId,
      filePath: args.sourceFile,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === 'observe') {
    if (!args.scopeId) die('--scope <id> is required for observe');
    const result = (await handler.handle({
      op: 'observe',
      dataDir,
      scopeId: args.scopeId,
    })) as {
      scopeId: string;
      results: { status: string; receipt?: { bytes: number } }[];
    };
    console.log(
      JSON.stringify(
        { scopeId: result.scopeId, ...summarizeObserveResults(result.results) },
        null,
        2,
      ),
    );
    return;
  }
  if (cmd === 'watch' || cmd === 'start') {
    const tick = async (): Promise<void> => {
      const runs = (await handler.handle({
        op: 'watch-once',
        dataDir,
      })) as {
        scopeId: string;
        results: { status: string; receipt?: { bytes: number } }[];
      }[];
      console.log(
        JSON.stringify(
          runs.map((run) => ({
            scopeId: run.scopeId,
            ...summarizeObserveResults(run.results),
          })),
          null,
          2,
        ),
      );
    };
    await tick();
    if (args.once) return;
    const intervalMs = 2000;
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        void tick();
      }, intervalMs);
      const stop = (): void => {
        clearInterval(timer);
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return;
  }
  if (cmd === 'observe-stop') {
    const result = await handler.handle({
      op: 'stop',
      dataDir,
      scopeId: args.scopeId,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === 'observe-resume') {
    const result = await handler.handle({
      op: 'resume',
      dataDir,
      scopeId: args.scopeId,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === 'forget-scope') {
    if (!args.scopeId) die('--scope <id> is required for forget-scope');
    const result = await handler.handle({
      op: 'forget-scope',
      dataDir,
      scopeId: args.scopeId,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === 'vault-status') {
    const result = await handler.handle({ op: 'status', dataDir });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === 'vault-resolve') {
    if (!args.contentHash) die('--hash <hex> is required for vault-resolve');
    if (!args.outputDir) die('--output <file> is required for vault-resolve');
    const result = await handler.handle({
      op: 'resolve',
      dataDir,
      contentHash: args.contentHash,
      outputPath: args.outputDir,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!(result as { ok?: boolean }).ok) process.exit(1);
  }
}

async function runSearch(args: ParsedArgs): Promise<void> {
  if (!args.query) die('search requires a query');
  const dataDir = resolveChronicleDataDir(args.dataDir);
  const limit =
    args.limit !== undefined && Number.isFinite(args.limit)
      ? args.limit
      : DEFAULT_SEARCH_LIMIT;
  const snippetChars =
    args.snippetChars !== undefined && Number.isFinite(args.snippetChars)
      ? args.snippetChars
      : DEFAULT_SNIPPET_CHARS;
  const role = args.role?.trim().toLowerCase();
  if (role && role !== 'user' && role !== 'assistant') {
    die('search --role must be user or assistant');
  }
  const matchMode = (args.matchMode ?? 'raw').trim().toLowerCase();
  if (matchMode !== 'raw' && matchMode !== 'normalized') {
    die('search --match must be raw or normalized');
  }
  const result = await getSearchHandler().handle({
    dataDir,
    query: args.query,
    ...(args.scopeId ? { scopeId: args.scopeId } : {}),
    ...(role === 'user' || role === 'assistant' ? { role } : {}),
    matchMode,
    limit,
    snippetChars,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'ok') process.exit(1);
}

async function runSearchCite(args: ParsedArgs): Promise<void> {
  if (!args.dataDir) die('search-cite requires --data-dir <dir>');
  if (!args.scopeId) die('search-cite requires --scope <id>');
  if (!args.conversationId) {
    die('search-cite requires --conversation-id <id>');
  }
  if (!args.contentHash) die('search-cite requires --hash <hex>');
  if (args.line === undefined) die('search-cite requires --line <n>');
  if (args.block === undefined) die('search-cite requires --block <n>');
  const result = await getSearchCiteHandler().handle({
    dataDir: args.dataDir,
    scopeId: args.scopeId,
    conversationId: args.conversationId,
    contentHash: args.contentHash,
    line: args.line,
    block: args.block,
    ...(args.neighbors ? { neighbors: true } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'ok') process.exit(1);
}

const reportBackupFailure = (): void => {
  console.log(
    JSON.stringify(
      evidenceBackupFail('integrity', 'operation-failed'),
      null,
      2,
    ),
  );
  process.exit(1);
};

async function runBackup(args: ParsedArgs): Promise<void> {
  if (!args.dataDir) die('backup requires --data-dir <dir>');
  if (!args.outputDir) die('backup requires --output <dir>');
  if (args.scopeIds.length === 0) die('backup requires --scope <id>');
  try {
    const result = await getEvidenceBackupHandler().handle({
      op: 'backup',
      dataDir: args.dataDir,
      outputDir: args.outputDir,
      scopeIds: args.scopeIds,
      ...(args.contentHashes.length > 0
        ? { contentHashes: args.contentHashes }
        : {}),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'ok') process.exit(1);
  } catch {
    reportBackupFailure();
  }
}

async function runRestore(args: ParsedArgs): Promise<void> {
  if (!args.backupDir) die('restore requires --backup <dir>');
  if (!args.dataDir) die('restore requires --data-dir <dir>');
  try {
    const result = await getEvidenceBackupHandler().handle({
      op: 'restore',
      backupDir: args.backupDir,
      dataDir: args.dataDir,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'ok') process.exit(1);
  } catch {
    reportBackupFailure();
  }
}

async function runRecoverEvidence(args: ParsedArgs): Promise<void> {
  if (!args.dataDir) die('recover-evidence requires --data-dir <dir>');
  if (!args.scopeId) die('recover-evidence requires --scope <id>');
  if (!args.contentHash) die('recover-evidence requires --hash <hex>');
  if (!args.outputDir) die('recover-evidence requires --output <file>');
  try {
    const result = await getEvidenceBackupHandler().handle({
      op: 'recover',
      dataDir: args.dataDir,
      scopeId: args.scopeId,
      contentHash: args.contentHash,
      outputPath: args.outputDir,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'ok') process.exit(1);
  } catch {
    reportBackupFailure();
  }
}

async function runReadRequest(args: ParsedArgs): Promise<void> {
  let request: unknown;
  try {
    const file = args.requestFile === '-' ? 0 : args.requestFile!;
    request = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    request = null;
  }
  const result =
    args.command === 'origin'
      ? getTurnOriginHandler().handle(request)
      : args.command === 'temporal'
        ? getTemporalHandler().handle(request)
        : await getRecallHandler().handle(request);
  console.log(JSON.stringify(result));
  process.exitCode =
    result.status === 'ok' ? 0 : result.status === 'partial' ? 2 : 1;
}

async function runContextPacket(args: ParsedArgs): Promise<void> {
  if (!args.requestFile) {
    die('context-packet requires --request <file>');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(args.requestFile, 'utf8'));
  } catch {
    die('context-packet --request must be readable JSON');
  }
  const parsed = parseContextPacketRequestFile(raw);
  if (!parsed.ok) {
    die(`context-packet invalid request: ${parsed.error}`);
  }
  const result = await getContextPacketHandler().handle(parsed.input);
  const rendered = JSON.stringify(result, null, 2);
  console.log(rendered);
  if (result.status === 'ok') {
    process.exitCode = 0;
    return;
  }
  if (result.status === 'partial') {
    process.exitCode = 2;
    return;
  }
  process.exitCode = 1;
}

async function runCodex(args: ParsedArgs): Promise<void> {
  try {
    if (!args.requestFile) throw Error();
    const raw = readFileSync(
      args.requestFile === '-' ? 0 : args.requestFile,
      'utf8',
    );
    const request = JSON.parse(raw);
    const watch = args.command === 'codex-watch';
    // Batched reads belong to the in-process recall adapter only.
    if (request?.op === 'scan' || (watch && request?.op !== 'capture'))
      throw Error();
    const handler = getCodexHandler();
    do {
      const result = await handler.handle(request);
      console.log(JSON.stringify(result));
      if (
        !(watch && result.status === 'unstable') &&
        !['stored', 'unchanged', 'ok'].includes(result.status)
      ) {
        if (!watch || result.status !== 'stopped') process.exitCode = 2;
        return;
      }
      if (watch) await pause(5000);
    } while (watch);
  } catch {
    console.log(JSON.stringify({ version: 1, status: 'invalid' }));
    process.exitCode = 2;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  switch (args.command) {
    case 'backfill':
      await runBackfill(args);
      break;
    case 'append-session':
      await runAppendSession(args);
      break;
    case 'queue':
      await runQueue(args);
      break;
    case 'inventory-chatgpt':
      await runInventoryChatgpt(args);
      break;
    case 'import-chatgpt':
      await runImportChatgpt(args);
      break;
    case 'record-derived':
      await runRecordDerived(args);
      break;
    case 'transform-record':
      await runTransformRecord(args);
      break;
    case 'transformation-provenance':
      await runTransformationProvenance(args);
      break;
    case 'provenance':
      await runProvenance(args);
      break;
    case 'interpret-source':
      await runInterpretSource(args);
      break;
    case 'evaluate-derived':
      await runEvaluateDerived(args);
      break;
    case 'current-understanding':
      await runCurrentUnderstanding(args);
      break;
    case 'chatgpt-conversation-view':
      await runChatGptConversationView(args);
      break;
    case 'chatgpt-conversation-locate':
      await runChatGptConversationLocate(args);
      break;
    case 'version':
      console.log(readCliVersion(packageRootFromDist()));
      break;
    case 'observe-init':
    case 'observe':
    case 'watch':
    case 'start':
    case 'observe-stop':
    case 'observe-resume':
    case 'forget-scope':
    case 'vault-status':
    case 'vault-resolve':
      await runObserve(args);
      break;
    case 'origin':
    case 'temporal':
    case 'recall':
      await runReadRequest(args);
      break;
    case 'search':
      await runSearch(args);
      break;
    case 'search-cite':
      await runSearchCite(args);
      break;
    case 'personal': {
      try {
        const result = await getPersonalHandler().handle(
          JSON.parse(
            readFileSync(
              args.requestFile === '-' ? 0 : args.requestFile!,
              'utf8',
            ),
          ),
        );
        console.log(JSON.stringify(result));
        if (result.status !== 'ok') process.exitCode = 2;
      } catch {
        console.log(JSON.stringify({ status: 'unavailable' }));
        process.exitCode = 2;
      }
      break;
    }
    case 'codex-watch':
    case 'codex':
      await runCodex(args);
      break;
    case 'context-packet':
      await runContextPacket(args);
      break;
    case 'backup':
      await runBackup(args);
      break;
    case 'restore':
      await runRestore(args);
      break;
    case 'recover-evidence':
      await runRecoverEvidence(args);
      break;
    default:
      console.error(`chronicle: unknown command '${args.command}'\n`);
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('chronicle:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
