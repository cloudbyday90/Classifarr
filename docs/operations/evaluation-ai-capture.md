# Check and configure evaluation AI-response capture

Reviewed 2026-12-29. Everything here is done in the app, on the Command Center. It does not
depend on how you installed Classifarr, and it needs no new service, template variable or data
folder. If you run more than one installation, each has its own settings and results.

## What is missing?

Policy replay tests your existing rules without calling AI. Some saved comparisons also need AI
responses that are stored for the current model, settings and evidence. "Cached AI response
missing" means that those responses were not available for that saved window. By itself it does not
mean that an import, the description vectors or the AI server failed.

Capture is off by default. A finished import and a completed policy replay do not turn it on.
Comparison paths that are not supported cannot be repaired by turning capture on or by raising the
limit. Saved coverage is not an accuracy score, and evaluation does not move media or change
policies.

## See the current state

Open the Command Center and find **Evaluation progress**. Under **AI-response capture** it shows:

- whether capture is on, and the daily limit;
- how many requests are already reserved for the current UTC day;
- the last saved result;
- the next check. "Not before" is the earliest time, not a promised start.

Reading this never starts AI work, reserves a request or resets a counter. If it says that the
configuration is unknown, do not treat capture as ready. Look at **Settings → Logs**, and do not
change database rows by hand.

## Check the AI model

An administrator can open **Background AI settings** and choose **Check AI model**. Classifarr then
asks the configured Ollama server for its list of models and the details of the configured model.
It does not generate text, load or download a model, contact a cloud provider or change a setting.
The check ends by itself after 15 seconds, or when you leave the page.

"Suitable" is about the model only. It does not mean that imports are finished or that capture may
run. For every other result, the page says what to do.

### Known cause: the model is listed more than once

Ollama 0.40.1 can list both the original model and its converted copy under the same name.
[Ollama 0.40.2](https://github.com/ollama/ollama/releases/tag/v0.40.2) includes the
[fix](https://github.com/ollama/ollama/pull/18874/files).

1. Check the version of the **Ollama server that Classifarr uses**. Find out which other
   applications share it, and choose a good time for its update.
2. Update that server the way you installed it, and keep its models and settings. An update of
   Classifarr does not update Ollama. Do not delete models as a workaround. For the Ollama app on
   Windows, see [its update guidance](https://github.com/ollama/ollama/blob/main/docs/faq.mdx).
3. Choose **Check AI model** again before you turn capture on.

With another version, or when the model is still listed twice, look at the Ollama server or at a
proxy in front of it. Let it offer one model with that name, or choose another local model in the
AI settings. Two entries with the same name can be different models, so Classifarr does not pick one.

## Turn it on — an administrator's decision

In **Background AI settings**, choose:

- **Off:** no new recurring requests.
- **When idle:** fills missing responses when this installation has no imports, no waiting work and
  enough memory.
- **Scheduled:** the same rules, but only between a daily start and end time in UTC. The start is
  included and the end is not. Windows that pass midnight work.

Set a **daily request safety limit** from 1 to 200, then save. Five is a small start. The limit is
not a currency budget. One comparison can need two responses, and failed or cancelled attempts
count too. Saving never sends a request, resets the counter of the day or ends a waiting time. The
choice survives a restart, and no page has to stay open. If somebody else changed the settings
meanwhile, refresh them before you save again.

The times are in UTC, not in the time zone of your browser or server, and they do not move with
daylight saving time.

While capture runs, Classifarr checks the settings and the other work again before every request
and about every two seconds while it waits. Turning capture off, changed settings, the end of the
window or new work of your own ends the wait. Ollama may finish a request that was already sent.

**Shared Ollama:** these settings coordinate only this installation. They cannot see requests from
another installation or application. If several share one server, turn capture on in one of them or
choose windows that do not overlap.

## Check the result and turn it off

Look at the last saved result and the time of the newest saved comparison on the Command Center.
Saving responses and using them in a comparison are separate steps, so a saved response does not
appear as a new comparison at once. Five requests do not promise five compared titles.

| Last result | What to do |
| --- | --- |
| disabled | No requests are planned. Turn capture on only if you want it. |
| ready for an admission check | Capture is on. Wait until this installation is idle. |
| responses saved | Wait until the next replay uses them. |
| waiting for replay | Wait for the replay. Look at the policy status if this stays. |
| quota exhausted | Wait for the next UTC day, or raise the limit on purpose. |
| deferred | Other work, an import, the model or the memory safeguard came first. |
| unavailable or unknown | Check the AI model and look at Settings → Logs before you try again. |

To stop, choose **Off** and save. The page then shows "disabled" instead of the last result.
Saved responses and the requests already reserved for the day stay. Imports and normal
classification do not depend on this setting.

If the policy status names the memory safeguard, let the normal waiting time pass. Do not reset
imports or turn off the safeguard to fill missing responses.

If a failure stays unexplained, open a GitHub issue from the project's issue page. Name the version,
the time, the result shown and the log IDs. Leave out passwords, keys, server addresses, prompts, raw
responses and database copies.

## Sources and scope

The limits and results were checked against the settings, the budget contract and the worker in the
repository. See the [first design](../architecture/evaluation-capture-guidance-design.md) and
[why the screens show no commands](../architecture/screens-without-terminal-commands-design.md),
which also names the command line options that remain for development.
