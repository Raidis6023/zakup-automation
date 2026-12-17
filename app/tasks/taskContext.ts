// Older clients display the same metadata as readable comment lines.
export function taskContext(comment: string) {
  const header = /^(?:Срок · (\d{2}\.\d{2}\.\d{4})\n)?(?:Предложенный исполнитель · ([^\n]+)\n)?(?:Источник · (\/messenger\?chat=[\da-f-]{36}&message=\d+)\n)?/.exec(comment);
  return { header: header?.[0] ?? "", deadline: header?.[1], person: header?.[2], source: header?.[3], text: comment.slice(header?.[0].length ?? 0) };
}
