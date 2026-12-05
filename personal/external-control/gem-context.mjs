import { createHash } from "node:crypto";

export const versionHash = (value) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
export const staticSystem = (system) =>
  system
    .replace(
      /\n*[[【](?:当前子智能体|Current subagent)\s*[:：][^\]\n】]+[\]】]\s*$/u,
      ""
    )
    .trim();
export const staticHash = (system) => versionHash(staticSystem(system));

export function gemBundle({
  system,
  member,
  team,
  route = "relay",
  version,
  instructionLimit = 8000
}) {
  const hash = staticHash(system);
  const protocol =
    route === "relay"
      ? `每批任务新建对话。调用 claim_subagent_relay_task，传 staticHash="${hash}"。只处理领取到的任务，保存 taskId、claimToken。使用 task.webPrompt 的动态材料；staticStale=true 时使用返回的全量提示并提醒重新导出 Gem。生成期间用 renew_subagent_relay_lease 续约。正文每段建议不超过15000个UTF-16码元，partIndex从0连续递增；contentChars始终是完整正文总长度，末段final=true。保留成对的<推演>和<交付>。失败先调用 get_subagent_relay_submission 查询进度。只有明确继续同一任务对话时才传continuesTaskId。`
      : "先用 list_dw_presets 检查版本；准备章节时调用 prepare_chapter_context，读取返回的章卡、人物和修订号。生成后调用 commit_chapter，传完整正文及需要更新的交接、人物状态、伏笔文档和原始baseRevisions。冲突时重新读取并整合，不能强行覆盖。不得把推演写入正文，不得虚构已调用工具。";
  const header = `${team.name} / ${member?.name ?? "团队主控"}\n${protocol}\n每次新对话先调用 list_dw_presets，检查当前目录versionHash；不一致时提醒重新导出。\n【DW-Version:${version}】\n【DW-Static:${hash}】`;
  const inline = header.length + system.length + 2 <= instructionLimit;
  return {
    route,
    teamId: team.id,
    ...(member ? { memberId: member.id } : {}),
    staticHash: hash,
    versionHash: version,
    instructions: inline
      ? `${system}\n\n${header}`
      : `${header}\n完整静态规则见随附知识文件，任务执行前必须遵循其中内容。`,
    knowledge: inline
      ? []
      : [
          {
            filename: `dw-${route}-${member?.id ?? team.id}.md`,
            content: system
          }
        ],
    instructionChars: inline
      ? header.length + system.length + 2
      : header.length + 32
  };
}
