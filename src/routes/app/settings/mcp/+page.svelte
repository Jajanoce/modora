<script lang="ts">
	import { onMount } from 'svelte';
	import { mcpStore } from '$lib/stores/mcp.svelte';
	import type { McpAuth, McpServerConfig, McpTransport } from '$lib/types/mcp';
	import { parseEnvLines, parseQuotedArgs } from '$lib/services/mcp/protocol';
	import { Button, Icon } from '$lib/components/ui';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';

	// ── Form state (shared for add + edit) ──────────────────────────────────
	let showForm = $state(false);
	let editingId = $state<string | null>(null);
	let formTransport = $state<McpTransport>('http');
	let formName = $state('');
	let formUrl = $state('');
	let formCommand = $state('');
	let formArgs = $state('');
	let formEnv = $state('');
	let formAuthType = $state<'none' | 'bearer'>('none');
	let formAuthToken = $state('');
	let formInjectResultsAsUser = $state(false);
	let formAskBeforeRun = $state(true);
	let formError = $state('');
	let pendingRemoval = $state<{ id: string; name: string } | null>(null);

	const isEditing = $derived(editingId !== null);

	function resetForm() {
		formName = '';
		formUrl = '';
		formCommand = '';
		formArgs = '';
		formEnv = '';
		formAuthType = 'none';
		formAuthToken = '';
		formInjectResultsAsUser = false;
		formAskBeforeRun = true;
		formError = '';
		editingId = null;
		showForm = false;
	}

	function openAddForm() {
		resetForm();
		formTransport = 'http';
		showForm = true;
	}

	function openEditForm(server: McpServerConfig) {
		editingId = server.id;
		formTransport = server.transport;
		formName = server.name;
		formUrl = server.url ?? '';
		formCommand = server.command ?? '';
		formArgs = (server.args ?? []).join(' ');
		formEnv = server.env
			? Object.entries(server.env)
					.map(([k, v]) => `${k}=${v}`)
					.join('\n')
			: '';
		formAuthType = server.auth?.type === 'bearer' ? 'bearer' : 'none';
		formAuthToken = server.auth?.type === 'bearer' ? server.auth.token : '';
		formInjectResultsAsUser = server.injectResultsAsUser ?? false;
		formAskBeforeRun = server.askBeforeRun !== false;
		formError = '';
		showForm = true;
	}

	function submitForm() {
		formError = '';
		if (!formName.trim()) {
			formError = 'Name is required';
			return;
		}
		if (formTransport === 'http' && !formUrl.trim()) {
			formError = 'URL is required';
			return;
		}
		if (formTransport === 'stdio' && !formCommand.trim()) {
			formError = 'Command is required';
			return;
		}
		if (formTransport === 'http' && formAuthType === 'bearer' && !formAuthToken.trim()) {
			formError = 'Token is required for bearer authentication';
			return;
		}

		const auth: McpAuth =
			formAuthType === 'bearer' ? { type: 'bearer', token: formAuthToken.trim() } : { type: 'none' };
		const args = formArgs.trim() ? parseQuotedArgs(formArgs) : [];
		const env = formEnv.trim() ? parseEnvLines(formEnv) : undefined;

		const data = {
			name: formName.trim(),
			transport: formTransport,
			url: formTransport === 'http' ? formUrl.trim() : undefined,
			command: formTransport === 'stdio' ? formCommand.trim() : undefined,
			args: formTransport === 'stdio' ? args : undefined,
			env: formTransport === 'stdio' ? env : undefined,
			auth: formTransport === 'http' ? auth : undefined,
			injectResultsAsUser: formInjectResultsAsUser,
			askBeforeRun: formAskBeforeRun
		};

		if (isEditing) {
			mcpStore.updateServer(editingId!, data);
		} else {
			mcpStore.addServer({ ...data, enabled: true });
		}
		resetForm();
	}

	function confirmRemoval() {
		const target = pendingRemoval; pendingRemoval = null;
		if (target) mcpStore.removeServer(target.id);
	}

	onMount(() => {
		void mcpStore.refreshTools();
	});
</script>

<div class="page z-settings-detail z-settings-mcp mcp-page mcp-sections settings-columns">
	<header class="page-header">
		<h2>MCP Servers</h2>
		<p>
			Connect Model Context Protocol servers so Tsuki can use tools.
		</p>
	</header>

	{#if mcpStore.capability === 'none'}
		<section class="section notice">
			<strong>MCP disabled on this server</strong>
			<span>
				The administrator of this deployment has not enabled MCP (set
				<code>MCP_ENABLED=server</code> to turn it on). No MCP requests will be sent.
			</span>
		</section>
	{/if}

	{#if mcpStore.capability === 'client'}
		<section class="section notice info">
			<strong>Desktop mode</strong>
			<span>HTTP servers connect directly. stdio servers run only in the server (web) build.</span>
		</section>
	{/if}

	{#if mcpStore.serverEnabled}
		<SettingsSection title="Servers">
			{#snippet actions()}
				<span class="section-actions">
					<span class="section-meta">{mcpStore.servers.length} CONFIGURED</span>
					<Button
						variant={showForm && !isEditing ? 'secondary' : 'primary'}
						onclick={() => (showForm && !isEditing ? resetForm() : openAddForm())}
					>
						<Icon name={showForm && !isEditing ? 'xmark' : 'plus'} size={13} />
						{showForm && !isEditing ? 'Cancel' : 'Add Server'}
					</Button>
				</span>
			{/snippet}

			{#if showForm}
				<div class="form-card">
					<div class="form-title">{isEditing ? 'Edit Server' : 'New Server'}</div>

					<div class="form-row">
						<label class="form-label" for="mcp-name">Name</label>
						<input id="mcp-name" class="settings-field" bind:value={formName} placeholder="Home Assistant" />
					</div>

					<div class="form-row">
						<span class="form-label">Transport</span>
						<div class="transport-toggle">
							<label class="transport-opt">
								<input
									type="radio"
									name="mcp-transport"
									value="http"
									checked={formTransport === 'http'}
									onchange={() => (formTransport = 'http')}
								/>
								HTTP
							</label>
							<label class="transport-opt">
								<input
									type="radio"
									name="mcp-transport"
									value="stdio"
									checked={formTransport === 'stdio'}
									onchange={() => (formTransport = 'stdio')}
								/>
								stdio
							</label>
						</div>
					</div>

					{#if formTransport === 'stdio'}
						<p class="form-hint">
							stdio is fail-closed: the full command line must be listed in
							<code>MCP_STDIO_ALLOWED_COMMANDS</code> (e.g.
							<code>npx -y @brave/brave-search-mcp-server</code>), and env vars must be named in
							<code>MCP_STDIO_ENV_ALLOWLIST</code>, otherwise this server stays disabled.
						</p>
					{/if}

					{#if formTransport === 'http'}
						<div class="form-row">
							<label class="form-label" for="mcp-url">URL</label>
							<input
								id="mcp-url"
								class="settings-field mono"
								bind:value={formUrl}
								placeholder="http://homeassistant.local:8123/api/mcp"
								type="url"
							/>
						</div>
						<div class="form-row">
							<span class="form-label">Auth</span>
							<div class="transport-toggle">
								<label class="transport-opt">
									<input
										type="radio"
										name="mcp-auth"
										value="none"
										checked={formAuthType === 'none'}
										onchange={() => (formAuthType = 'none')}
									/>
									None
								</label>
								<label class="transport-opt">
									<input
										type="radio"
										name="mcp-auth"
										value="bearer"
										checked={formAuthType === 'bearer'}
										onchange={() => (formAuthType = 'bearer')}
									/>
									Bearer
								</label>
							</div>
						</div>
						{#if formAuthType === 'bearer'}
							<div class="form-row">
								<label class="form-label" for="mcp-token">Token</label>
								<input
									id="mcp-token"
									class="settings-field mono"
									bind:value={formAuthToken}
									placeholder="Long-lived access token"
									type="password"
								/>
							</div>
						{/if}
					{:else}
						<div class="form-row">
							<label class="form-label" for="mcp-command">Command</label>
							<input id="mcp-command" class="settings-field mono" bind:value={formCommand} placeholder="npx" />
						</div>
						<div class="form-row">
							<label class="form-label" for="mcp-args">Arguments</label>
							<input
								id="mcp-args"
								class="settings-field mono"
								bind:value={formArgs}
								placeholder="-y mcp-searxng"
							/>
						</div>
						<div class="form-row">
							<label class="form-label" for="mcp-env">
								Env Vars
								<span class="form-hint">KEY=value per line</span>
							</label>
							<textarea
								id="mcp-env"
								class="settings-field form-textarea"
								bind:value={formEnv}
								placeholder="SEARXNG_URL=http://your-searxng-host:8080"
								rows="3"
							></textarea>
						</div>
					{/if}

					{#if formError}
						<p class="form-error">{formError}</p>
					{/if}

					<label class="checkbox-row">
						<input type="checkbox" bind:checked={formAskBeforeRun} />
						<span class="checkbox-text">
							<span class="ck-t">Ask before running tools</span>
							<span class="form-hint">Shows each tool call with its arguments so you can run or skip it.</span>
						</span>
					</label>

					<label class="checkbox-row">
						<input type="checkbox" bind:checked={formInjectResultsAsUser} />
						<span class="checkbox-text">
							<span class="ck-t">Inject text tool results as user messages</span>
							<span class="form-hint">Helps with local/SLIM models that ignore strict tool-role messages.</span>
						</span>
					</label>

					<div class="form-actions">
						{#if isEditing}
							<Button variant="secondary" onclick={resetForm}>Cancel</Button>
						{/if}
						<Button onclick={submitForm}>
							{isEditing ? 'Save Changes' : 'Add Server'}
						</Button>
					</div>
				</div>
			{/if}

			{#if mcpStore.servers.length === 0 && !showForm}
				<div class="empty">
					<b>No servers yet</b>
					<span>No servers configured. Add one above to get started.</span>
				</div>
			{/if}

			{#if mcpStore.servers.length > 0}
			<ul class="server-list">
				{#each mcpStore.servers as server (server.id)}
					<li class="server-card">
						<div class="server-info">
							<span class="server-name">{server.name}</span>
							<span class="server-meta">
								{server.transport === 'http'
									? server.url
									: `${server.command} ${(server.args ?? []).join(' ')}`}
							</span>
							<span class="server-badges">
								{#if server.transport === 'http' && server.auth?.type === 'bearer'}
									<span class="ui-badge">auth</span>
								{/if}
								{#if server.askBeforeRun === false}
									<span class="ui-badge" title="Tools run without asking">auto-run</span>
								{/if}
								<span class="ui-badge">{server.transport}</span>
							</span>
						</div>
						<div class="server-actions">
							<span class="status-inline" class:off={!server.enabled}>
								<span class="led-square" aria-hidden="true"></span>
								{server.enabled ? 'Enabled' : 'Disabled'}
							</span>
							<Switch
								checked={server.enabled}
								onchange={() => mcpStore.toggleServer(server.id)}
								label={`Enable ${server.name}`}
							/>
							<Button
								variant="ghost"
								onclick={() => openEditForm(server)}
								title="Edit server"
								aria-label="Edit server"
							>
								<Icon name="pencil" size={13} />
							</Button>
							<Button
								variant="danger"
								onclick={() => (pendingRemoval = { id: server.id, name: server.name })}
								title="Remove server"
								aria-label="Remove server"
							>
								<Icon name="trash" size={13} />
							</Button>
						</div>
					</li>
				{/each}
			</ul>
			{/if}
		</SettingsSection>

		<SettingsSection title="Available Tools">
			{#snippet actions()}
				<span class="section-actions">
					<span class="section-meta">{mcpStore.tools.length} {mcpStore.tools.length === 1 ? 'TOOL' : 'TOOLS'}</span>
					<Button variant="secondary" onclick={() => mcpStore.refreshTools()} disabled={mcpStore.isLoadingTools}>
						<Icon name="refresh" size={13} />
						{mcpStore.isLoadingTools ? 'Loading…' : 'Refresh'}
					</Button>
				</span>
			{/snippet}

			{#if mcpStore.toolsError}
				<p class="form-error">{mcpStore.toolsError}</p>
			{/if}

			{#if mcpStore.serverErrors.length > 0}
				<ul class="server-error-list">
					{#each mcpStore.serverErrors as error (error.serverId)}
						<li class="form-error">
							<strong>{error.serverName}:</strong>
							{error.message}
						</li>
					{/each}
				</ul>
			{/if}

			{#if mcpStore.tools.length === 0 && !mcpStore.isLoadingTools && mcpStore.serverErrors.length === 0}
				<div class="empty">
					<b>No tools available</b>
					<span>
						{mcpStore.enabledServers.length === 0
							? 'Enable a server above to see its tools.'
							: 'No tools found. Check that your MCP servers are running.'}
					</span>
				</div>
			{/if}

			{#if mcpStore.tools.length > 0}
				<ul class="tool-list">
					{#each mcpStore.tools as tool (tool.serverId + '/' + tool.name)}
						<li class="tool-card">
							<div class="tool-info">
								<span class="tool-name">{tool.name}</span>
								<span class="tool-meta">
									{tool.serverName}{#if tool.description}{' · '}{tool.description}{/if}
								</span>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</SettingsSection>
	{/if}
	<ConfirmDialog open={pendingRemoval !== null} kicker="MCP" title="Remove server?" confirmLabel="Remove server" danger
		text={pendingRemoval ? `Remove "${pendingRemoval.name}"? Its saved connection details will be deleted from this device.` : ''}
		onCancel={() => (pendingRemoval = null)} onConfirm={confirmRemoval} />
</div>

<style>
	.mcp-page > .page-header,
	.mcp-page > .notice { grid-column: 1 / -1; }

	@container (min-width: 900px) {
		.mcp-page.mcp-sections.settings-columns { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
	.mcp-page :global(.settings-group) {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.mcp-page.z-settings-mcp .notice {
		display: flex;
		align-items: center;
		gap: 14px;
		margin: 0;
		padding: 11px 16px;
		border: 1px solid var(--hairline);
		border-left: 3px solid var(--color-signal);
		border-radius: 0;
		background: var(--l1);
		box-shadow: none;
	}

	.mcp-page.z-settings-mcp .notice strong {
		flex: 0 0 auto;
		color: var(--color-signal-text);
		font: 700 9.5px/1.3 var(--font-display);
		letter-spacing: 0.14em;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.mcp-page.z-settings-mcp .notice span {
		min-width: 0;
		color: var(--ink-2);
		font: 400 12.5px/1.5 var(--font-ui);
	}

	.mcp-page code {
		padding: 0 3px;
		border-radius: 0;
		background: var(--l3);
		color: var(--ink);
		font: 400 11.5px/1.5 var(--font-display);
	}

	.form-card {
		display: flex;
		flex-direction: column;
		gap: 14px;
		margin: 0;
		padding: 0 0 16px;
		border: 0;
		border-bottom: 1px solid var(--hairline);
		border-radius: 0;
		background: transparent;
	}
	.form-card:last-child { padding-bottom: 0; border-bottom: 0; }

	.form-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		color: var(--ink-2);
		font: 700 10px/1.3 var(--font-display);
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}

	.form-row {
		display: flex;
		flex-direction: column;
		min-width: 0;
		align-items: stretch;
		gap: 7px;
	}

	.form-label {
		min-width: 0;
		color: var(--ink-3);
		font: 700 10px/1.3 var(--font-display);
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}

	.mcp-page.z-settings-detail .form-card :global(.settings-field:not(textarea)) {
		height: 36px;
		padding: 0 11px;
		font: 400 13px/1.45 var(--font-ui);
	}
	.mcp-page.z-settings-detail .form-card :global(.settings-field.mono) {
		font: 400 12px/1.45 var(--font-display);
		letter-spacing: 0;
	}
	.mcp-page.z-settings-detail .form-card :global(.settings-field.form-textarea) {
		height: auto;
		min-height: 160px;
		padding: 10px 11px;
		resize: vertical;
		font: 400 12px/1.55 var(--font-display);
	}

	.form-hint { font-size: 12px; font-weight: 400; line-height: 1.45; color: var(--ink-3); }
	.form-label .form-hint { letter-spacing: 0; text-transform: none; font-family: var(--font-ui); }

	.transport-toggle {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 3px;
		padding: 3px;
		border: 1px solid var(--in-edge);
		background: var(--l3);
	}

	.transport-opt {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 0 12px;
		border: 1px solid transparent;
		color: var(--ink-2);
		font-size: 12.5px;
		font-weight: 500;
		cursor: pointer;
	}
	.transport-opt:hover { background: var(--l4); color: var(--ink); }
	.transport-opt:has(input:checked) {
		background: var(--ink);
		color: var(--l2);
		font-weight: 700;
		box-shadow: var(--sh-seg);
	}
	/* Keep the focus outline readable against the active segment fill. */
	.transport-opt:has(input:focus-visible) {
		background: var(--l3);
		color: var(--ink);
	}

	.checkbox-row {
		position: relative;
		display: flex;
		align-items: center;
		gap: 9px;
		font-size: 13px;
		color: var(--ink-2);
		user-select: none;
	}
	.mcp-page .checkbox-row input {
		flex: 0 0 18px;
		width: 18px;
		height: 18px;
		margin: 0;
	}
	.checkbox-text { display: flex; flex-direction: column; min-width: 0; }
	.checkbox-row .ck-t { color: var(--ink-2); }
	.checkbox-row input:checked ~ .checkbox-text .ck-t { color: var(--ink); }
	.checkbox-row .form-hint { margin-left: 0; }

	.form-error {
		margin: 0;
		padding: 9px 12px;
		border: 1px solid var(--hairline);
		border-left: 3px solid var(--danger);
		background: var(--color-error-bg);
		color: var(--color-error-text);
		font: 600 12px/1.45 var(--font-ui);
	}
	.server-error-list { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }

	.form-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px;
		padding: 0 3px 3px 0;
	}

	.section-actions { display: inline-flex; align-items: center; gap: 10px; }
	.section-meta {
		color: var(--ink-3);
		font: 700 9.5px/1.3 var(--font-display);
		letter-spacing: 0.14em;
		text-transform: uppercase;
		white-space: nowrap;
	}
	.mcp-page .section-actions :global(.btn) { min-height: 28px; padding: 0 10px; font-size: 11.5px; }

	.server-list,
	.tool-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	.server-card,
	.tool-card {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		padding: 12px 0;
		border: 0;
		border-bottom: 1px solid var(--hairline);
		border-radius: 0;
		background: transparent;
	}
	.server-card:last-child,
	.tool-card:last-child { border-bottom: 0; }
	.tool-card { align-items: center; padding: 10px 0; }

	.server-info,
	.tool-info {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.server-info { flex: 1 1 180px; gap: 4px; }

	.server-name,
	.tool-name {
		overflow-wrap: anywhere;
		color: var(--ink);
	}
	.server-name { font-weight: 700; font-size: 13px; line-height: 1.35; }
	.tool-name { font: 700 12.5px/1.35 var(--font-display); }

	.server-meta,
	.tool-meta {
		overflow-wrap: anywhere;
		color: var(--ink-3);
	}
	.server-meta { font: 400 11px/1.45 var(--font-display); white-space: normal; }
	.tool-meta { margin-top: 2px; font: 400 12px/1.45 var(--font-ui); }
	.server-card { flex-wrap: wrap; row-gap: 8px; }

	.server-badges { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
	.server-badges .ui-badge {
		padding: 3px 7px;
		border: 1px solid var(--in-edge);
		border-radius: 0;
		background: var(--l3);
		color: var(--ink-2);
		font: 400 9.5px/1.2 var(--font-display);
		letter-spacing: 0.1em;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.server-actions {
		flex: 1 1 auto;
		justify-content: flex-end;
		flex-wrap: wrap;
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}
	.server-actions :global(.btn) { min-height: 30px; padding: 0 8px; }
	.status-inline {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-family: var(--font-display);
		font-size: 10.5px;
		letter-spacing: 0.08em;
		color: var(--ok-text);
		white-space: nowrap;
	}
	.status-inline.off { color: var(--ink-3); }
	.led-square {
		width: 7px;
		height: 7px;
		background: var(--ok);
		box-shadow: 0 0 8px var(--ok);
		display: inline-block;
		flex: none;
	}
	.status-inline.off .led-square { background: var(--ink-3); box-shadow: none; }

	.empty {
		padding: 22px 16px;
		border: 1px dashed var(--in-edge);
		border-radius: 0;
		color: var(--ink-3);
		font: 400 12.5px/1.5 var(--font-ui);
		text-align: center;
	}
	.empty b { display: block; margin-bottom: 3px; color: var(--ink-2); font-size: 13px; font-weight: 600; }
	@media (max-width: 640px) {
		.mcp-page.z-settings-mcp .notice { flex-direction: column; align-items: flex-start; gap: 4px; }
		.server-card { flex-direction: column; align-items: stretch; }
		.server-actions { justify-content: flex-start; }
	}
</style>
