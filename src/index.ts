import * as core from '@actions/core';
import { INPUT_NAMES, parseConfig, type RawInputs } from './config.js';

function readInputs(): RawInputs {
  const raw = {} as RawInputs;
  for (const name of INPUT_NAMES) raw[name] = core.getInput(name);
  return raw;
}

function run(): void {
  try {
    const config = parseConfig(readInputs());
    // Secrets supplied as inputs must never appear in logs.
    if (config.apiKey) core.setSecret(config.apiKey);
    core.setSecret(config.githubToken);

    core.notice(
      `ci-fix-bot scaffold: provider=${config.provider} model=${config.model} mode=${config.mode}`,
    );
    core.setOutput('failure-class', '');
    core.setOutput('verified-count', '0');
    core.setOutput('comment-url', '');
  } catch (error) {
    core.setFailed(error instanceof Error ? error.message : String(error));
  }
}

run();
