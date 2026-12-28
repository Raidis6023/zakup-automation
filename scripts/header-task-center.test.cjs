const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");

function load(file, imports) {
  const {outputText} = ts.transpileModule(fs.readFileSync("app/"+file, "utf8"), {
    fileName: file,
    compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX},
  });
  const result = {};
  new Function("exports","require",outputText)(result, name =>
    imports[name] ?? (name.startsWith("react") ? require(name) : {default:()=>null}));
  return result;
}

test("Header tasks switch the same drawer as the bell and close on a second click", () => {
  let index = 0;
  const state = [];
  const Header = load("HomeHeaderActions.tsx", {
    "next/navigation": {usePathname:()=>"/ved/orders",useRouter:()=>({})},
    "@/lib/workspace/policy": {roleCaption:()=>""},
    "../lib/supabase/client": {createClient:()=>({rpc:async()=>({data:[]})})},
    "./NoticeCenter": {useInbox:()=>({})},
    "./useWorkspaceTasks": {default:()=>({snapshot:null})},
    react: {
      useEffect(){}, useMemo:fn=>fn(), useRef:()=>({current:null}), useCallback:fn=>fn,
      useState(initial) {
        const i=index++;
        if (!(i in state)) state[i]=typeof initial==="function"?initial():initial;
        return [state[i], value=>{state[i]=typeof value==="function"?value(state[i]):value}];
      }
    },
  }).default;
  function buttons(){
    index=0;
    const result={};
    function visit(node){
      if(Array.isArray(node))return node.forEach(visit);
      if(!node?.props)return;
      if(node.type==="button")result[node.props["aria-label"]]=node.props;
      visit(node.props.children);
    }
    visit(Header());
    return [result["Задачи"],result["Уведомления"]];
  }
  for(const [tasks,bell,click] of [[false,false,0],[true,false,1],[false,true,0],[true,false,0],[false,false,null]]){
    const pair=buttons();
    assert.deepEqual(pair.map(b=>b["aria-expanded"]),[tasks,bell]);
    for(const b of pair)assert.equal(b["aria-controls"],"workspace-right-panel");
    if(click!==null)pair[click].onClick();
  }
});

test("Task center links target the right work or admin card and hide other queues",()=>{
  const models=load("HomeTasksData.ts",{});
  for(const admin of [false,true]){
    const path=admin?"/admin":"/ved/orders";
    const Panel=load("HomeRightPanel.tsx",{
      "next/navigation":{usePathname:()=>path},
      "./HomeTasksData":models,
      "./HomeHeaderIcons":{HomeBellIcon:()=>null,HomeTasksIcon:()=>null}
    }).default;
    const task={status:"in_progress",created_by:"other",taken_by:"me",urgency:"current"};
    const snapshot={mode:admin?"admin":"work",department:"analyst",user_id:"me",is_admin:admin,notes:[],
      tasks:[{...task,id:"A",title:"Work task",target_department:"analyst"}],
      admin_tasks:[{...task,id:"B",title:"Admin task",target_department:"admin"}]};
    const panel=tab=>renderToStaticMarkup(React.createElement(Panel,{tab,change:()=>{},feed:{snapshot}},"Bell content"));
    const html=panel("tasks");
    const list=admin?"/admin/tasks":"/tasks";
    assert.ok(html.includes('id="workspace-right-panel"'));
    assert.ok(html.includes('href="'+list+'"'));
    assert.ok(html.includes('href="'+list+'?task='+(admin?"B":"A")+'"'));
    assert.ok(!html.includes(admin?"Work task":"Admin task"));
    assert.ok(!html.includes("Завершить"));
    assert.ok(panel("notifications").includes("Bell content"));
    assert.ok(!panel(null).includes("Центр задач"));
  }
});
