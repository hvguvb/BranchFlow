#let r = json(bytes(sys.inputs.at("data")))
#let ar = r.lang == "ar"
#let navy = rgb("#102e44")
#let teal = rgb("#00695d")
#let muted = rgb("#496375")
#let n = r.columns.len()
#let tight = n >= 8
#let start = if ar { right } else { left }
#let finish = if ar { left } else { right }
#set document(title: r.title, author: "BranchFlow")
#set text(font: ("Arial", "DejaVu Sans", "Noto Sans Arabic", "Liberation Sans"), size: 10pt,
  dir: if ar { rtl } else { ltr }, lang: r.lang, fill: navy)
#set par(leading: 0.5em)
#set page(paper: "a4", flipped: tight, margin: (x: 13mm, y: 19mm),
  header: [
    #text(weight: "bold", fill: teal, dir: ltr)[BranchFlow]
    #h(1fr) #text(size: 9pt, fill: muted, dir: ltr)[SYP   /   Asia/Damascus]
    #v(1mm)
    #line(length: 100%, stroke: 0.5pt + rgb("#c8d6de"))
  ],
  footer: context [
    #line(length: 100%, stroke: 0.5pt + rgb("#c8d6de"))
    #v(1mm)
    #text(size: 8pt, fill: muted, dir: ltr, r.asOf)
    #h(1fr)
    #text(size: 8pt, fill: muted, dir: ltr)[#counter(page).display("1 / 1", both: true)]
  ])
#align(start)[#text(size: 21pt, weight: "bold", r.title)]
#v(1mm)
#text(size: 10pt, fill: muted)[
  #for (i, value) in r.filters.enumerate() {
    if i > 0 { h(4pt); text(fill: teal, "•"); h(4pt) }
    text(dir: if i == 1 and value.contains("–") { ltr } else { auto }, value)
  }
]
#v(4mm)
#let widths = r.columns.map(col => {
  if ("product", "branch", "warehouse", "register", "description").contains(col.key) { 1.7fr }
  else if ("soldUnits", "returnedUnits", "netUnits").contains(col.key) { 0.78fr }
  else if col.key == "sku" { 1.22fr }
  else { 1.1fr }
})
#let body-row(values, last: false) = values.enumerate().map(pair => {
  let (i,value) = pair
  let col = r.columns.at(i)
  let latin = col.numeric or (not last and ("period","sku","code").contains(col.key))
  let strong = last or col.key == "netSalesSyp" or col.key == "balanceSyp"
  table.cell(breakable: false, align: if col.numeric { finish + horizon } else { start + horizon },
    fill: if last { rgb("#d7f1ea") } else { auto },
    text(dir: if latin { ltr } else { auto }, weight: if strong { "bold" } else { "regular" },
      fill: if last { teal } else { navy }, value))
})
#set text(size: if tight { 8.3pt } else { 9.5pt })
#table(
  columns: widths, align: start + horizon,
  inset: (x: if tight { 3.5pt } else { 6pt }, y: 7pt),
  stroke: none, fill: (_, y) => if calc.odd(y) { white } else { rgb("#eff5f7") },
  table.header(..r.columns.map(col => table.cell(fill: navy,
    align: if col.numeric { finish + horizon } else { start + horizon },
    text(fill: white, weight: "bold", col.label)))),
  ..r.rows.map(row => body-row(row)).flatten(),
  ..body-row(r.total, last: true),
)
#if r.rows.len() == 0 {
  v(6pt)
  align(center, text(fill: muted, if ar { "لا توجد سجلات مطابقة" } else { "No matching records" }))
}
