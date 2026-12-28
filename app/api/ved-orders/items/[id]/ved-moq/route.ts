// Legacy clients must not recalculate quantities outside the audited terms editor.
export function POST() {
  return Response.json({ok:false,error:"Обновите страницу. Используйте раздел «Количество к производству и MOQ»."},{status:409});
}
