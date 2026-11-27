export default function CoverTest({ market: _market }: { market: string }) {
  return <section className="rounded-lg border border-current/20 p-4" role="status">
    <h2 className="mb-2 font-semibold">А/Б-тестирование отключено</h2>
    <p>А/Б-тестирование временно отключено до согласования и функциональной приёмки.</p>
  </section>;
}
