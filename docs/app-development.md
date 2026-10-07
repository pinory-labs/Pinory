# Pinory 鎵╁睍杩愯鏃舵灦鏋?
鏈枃瀹氫箟 Pinory 瀵?App銆佹彃浠跺拰 Skill 鐨勭粺涓€寮€鏀捐竟鐣屻€備换鍔?App 鍙槸涓€涓笟鍔″疄鐜帮紝鐢ㄦ潵楠岃瘉杩欏鍚堝悓锛屼笉鍏佽鍙嶅悜姹℃煋 core銆?
## 涓€銆佷笁绉嶆墿灞曡韩浠?
| 韬唤 | 鐩綍 | 娓呭崟 | UI | 鍏稿瀷鐢ㄩ€?|
|---|---|---|---|---|
| App | `resources/apps`銆乣userdata/.pi/apps`銆乣<project>/.pi/apps` | `app.json` | 蹇呴』鏈?| 闇€瑕佺嫭绔嬬晫闈㈠拰浜や簰鐨勫姛鑳?|
| 鎻掍欢 | `resources/extensions`銆乣userdata/.pi/extensions`銆乣<project>/.pi/extensions` | `plugin.json` | 鍙€?| 鍚庡彴鏈嶅姟銆佸伐鍏枫€侀閬撱€丮CP銆佹棤鐣岄潰鑳藉姏 |
| Skill | 鐢?App/鎻掍欢澹版槑锛屾垨鐙珛 Skill 鐩綍 | `SKILL.md` | 鏃?| 鎻愮ず璇嶃€佸伐浣滄祦鍜岀煡璇?|

鐩綍鍐冲畾韬唤锛岃韩浠藉喅瀹氳缃懡鍚嶇┖闂达紱鑳藉姏鍚堝悓鐩稿悓銆侫pp 涓嶆斁鍏ユ彃浠剁洰褰曪紝鎻掍欢涔熶笉澹版槑 App銆?
## 浜屻€佸涓讳笌鎵╁睍鐨勮竟鐣?
Pinory core 鍙彁渚涢€氱敤瀹夸富鑳藉姏锛氬彂鐜般€佸惎鍋溿€侀厤缃€佹潈闄愩€侀殧绂汇€佹暟鎹牴銆侀」鐩笂涓嬫枃銆佽繘绋嬬洃鐫ｃ€佷簨浠舵€荤嚎銆佷細璇?妯″瀷璋冪敤銆佸伐鍏锋敞鍐屻€侀€氱煡鍜?HTTP/RPC 鍒嗗彂銆?
鎵╁睍鎷ユ湁涓氬姟妯″瀷銆佷笟鍔?API銆佷笟鍔?UI銆佷笟鍔℃暟鎹?schema 鍜屼笟鍔¤縼绉汇€俢ore 绂佹鍑虹幇 `pi-tasks`銆佹枃浠朵笟鍔°€佽蹇嗕笟鍔＄瓑涓撶敤鍒嗘敮銆?
鎵╁睍閫氳繃涓€涓?`ExtensionContext` 鑾峰彇鑳藉姏銆侰ontext 蹇呴』甯︽湁 `principal`锛坄app:<id>` 鎴?`plugin:<id>`锛夈€乣scope`銆乣projectDir`銆佹湁鏁堟暟鎹牴鍜屾巿鏉冪粨鏋溿€傛墿灞曚笉鑳界洿鎺ヨ鍙栧涓诲叏灞€瀵硅薄锛屼篃涓嶈兘鑷鎷兼帴瓒婃潈璺緞銆?
## 涓夈€佽兘鍔涘悎鍚?
鑳藉姏鎸夊０鏄庡拰鎺堟潈鍚屾椂鐢熸晥銆傚０鏄庡彧鏄敵璇凤紝鏉冮檺绛栫暐銆侀殧绂荤幆澧冨拰椤圭洰璁剧疆鍏卞悓璁＄畻鏈€缁堢粨鏋溿€?
```ts
interface ExtensionManifestCapabilities {
  skills?: string[];
  tools?: ToolDeclaration[];
  serverApis?: ServerApiDeclaration[];
  projectServices?: ProjectServiceDeclaration[];
  backgroundServices?: BackgroundServiceDeclaration[];
  channels?: ChannelDeclaration[];
  mcp?: McpDeclaration;
  llm?: LlmDeclaration;
  secrets?: SecretDeclaration[];
}

interface ExtensionContext {
  principal: { kind: "app" | "plugin"; id: string };
  scope: "system" | "global" | "project";
  projectDir?: string;
  data: { root(scope: "project" | "global" | "system"): string };
  config: { get(): unknown; watch(listener: () => void): () => void };
  authorize(request: AuthorizationRequest): Promise<AuthorizationResult>;
  events: { publish(topic: string, payload: unknown): void; subscribe(topic: string, listener: EventListener): () => void };
  tools: { register(tool: ToolDefinition): Disposable };
  api: { register(route: ServerApiDefinition): Disposable };
  services: { register(service: ServiceDefinition): Disposable };
  sessions: { create(request: SessionRequest): Promise<SessionHandle> };
  notifications: { send(message: Notification): Promise<void> };
}
```

App 鍜屾彃浠朵娇鐢ㄧ浉鍚岀殑鏈嶅姟銆丄PI銆佸伐鍏枫€丼kill銆佹暟鎹拰璁剧疆鍚堝悓锛涘樊寮傚彧鏈夎韩浠界洰褰曞拰 UI 鍏ュ彛銆傛湭澹版槑銆佹湭鎺堟潈鎴栬秴鍑洪殧绂绘牴鐨勮皟鐢ㄥ繀椤诲け璐ャ€?
## 鍥涖€佺洰褰曘€佹暟鎹笌闅旂

鏈夋晥鐩綍姘歌繙鏄互涓嬮泦鍚堢殑浜ら泦锛?
```text
manifest.directoryAccess
鈭?manifest.dataScopes
鈭?installation scope
鈭?project permission roots
鈭?isolated runner roots
```

鏁版嵁鏍瑰浐瀹氱敱瀹夸富璁＄畻锛?
```text
<project>/.pi/data/app.<id>/...
<project>/.pi/data/plugin.<id>/...
<userdata>/.pi/data/app.<id>/...
<userdata>/.pi/data/plugin.<id>/...
```

椤圭洰瀹夎鍙兘鎷ユ湁椤圭洰鏁版嵁锛涘叏灞€瀹夎鍙互鎷ユ湁椤圭洰鏁版嵁鍜屽叏灞€鏁版嵁锛涚郴缁熷畨瑁呭彲浠ヨ鍙栫郴缁熻祫婧愩€傞殧绂荤幆澧冧紭鍏堢骇鏈€楂橈紝涓嶈兘閫氳繃 manifest 澹版槑缁曡繃銆?
## 浜斻€佺敓鍛藉懆鏈?
1. 鍙戠幇锛氭寜 system 鈫?global 鈫?project 瑙ｆ瀽鍚?ID 瑕嗙洊銆?2. 鏍￠獙锛氭竻鍗曘€佸叆鍙ｃ€乻chema銆佸０鏄庤兘鍔涘拰璺緞銆?3. 鎺堟潈锛氭牴鎹墿灞曡韩浠姐€侀」鐩瓥鐣ュ拰闅旂閰嶇疆鐢熸垚鏈夋晥鑳藉姏銆?4. 婵€娲伙細鍔犺浇 Skill銆佹敞鍐屽伐鍏?API/鏈嶅姟/棰戦亾銆?5. 杩愯锛氭墍鏈夎皟鐢ㄩ€氳繃 Context 鍜屽涓荤洃鐫ｅ櫒銆?6. 閲嶈浇锛氬厛鎾ら攢娉ㄥ唽锛屽啀鍋滄鏈嶅姟锛屽啀閲嶆柊鍔犺浇銆?7. 鍗歌浇锛氭挙閿€杩炴帴銆佷簨浠惰闃呫€佸伐鍏枫€丄PI銆佹暟鎹?watcher銆?
闀块┗鏈嶅姟蹇呴』鐢遍€氱敤 supervisor 鐩戠潱锛屾敮鎸佸惎鍔ㄨ秴鏃躲€佸仠姝㈣秴鏃躲€佸穿婧冨洖鏀躲€侀殧绂?runner 鍜屽璁°€傛湇鍔℃竻鍗曚笉寰楀啓涓氬姟鍚嶇О鍒ゆ柇銆?
## 鍏€丄pp UI 鍚堝悓

App UI 閫氳繃 `/api/apps/open` 鑾峰緱鐭湡杩炴帴鍜屽垵濮嬬姸鎬侊紝浣跨敤 `read`銆乣save`銆乣action`銆乣dirty` 娑堟伅銆俙save` 蹇呴』鎼哄甫 `revision` 鍜屽箓绛?`requestId`锛涚増鏈啿绐佽繑鍥?409锛孶I 閲嶆柊璇诲彇鍚庡悎骞躲€備笟鍔?API 閫氳繃鎵╁睍澹版槑鐨?server API 璋冪敤锛屼笉鍦?AppHost 涓鍔犱笟鍔″垎鏀€?
璁剧疆缁熶竴浣跨敤 `configSchema`銆乣uiHints`銆乣configPanel` 鍜?`apps.entries.<id>`锛涙彃浠跺搴?`plugins.entries.<id>`銆傝缃〃鍗曘€丷PC銆佸瘑閽ャ€佸樊寮備繚瀛樺拰閲嶈浇閫昏緫鍏辩敤瀹夸富瀹炵幇銆?
## 涓冦€佸摢浜涜兘鍔涘睘浜?core

灞炰簬 core锛氶」鐩?浼氳瘽鏋氫妇銆佹潈闄愬拰闅旂銆佹暟鎹牴璁＄畻銆佹墿灞曞彂鐜般€侀厤缃悎骞躲€佹湇鍔＄洃鐫ｃ€佽繘绋嬫墽琛屻€佸伐鍏锋敞鍐屻€佷簨浠舵€荤嚎銆佹ā鍨?浼氳瘽闂ㄩ潰銆侀€氱煡闂ㄩ潰銆丠TTP/RPC 鍒嗗彂銆佸璁″拰璧勬簮闄愬埗銆?
涓嶅睘浜?core锛氫换鍔＄被鍨嬨€佹彁閱掕鍒欍€佸績璺宠涔夈€佹ⅵ澧冩祦绋嬨€佹枃浠堕瑙堜笟鍔°€佽蹇嗗悎骞剁瓥鐣ャ€佸叿浣撻閬?UI銆佷笟鍔℃暟鎹枃浠舵牸寮忋€?
## 鍏€佸紑鍙戣€呴獙鏀舵爣鍑?
鏂版墿灞曞繀椤昏兘鍙€氳繃 manifest 鍜?`ExtensionContext` 鎺ュ叆锛涗笉寰椾慨鏀?core 涓殑涓氬姟 `if (id === ...)` 鍒嗘敮銆傚繀椤昏鐩栵細鏉冮檺鎷掔粷銆侀」鐩?鍏ㄥ眬鏁版嵁銆侀殧绂昏繍琛屻€佹湇鍔￠噸杞姐€丄PI 閴存潈銆侀厤缃繚瀛樸€佽繛鎺ュけ鏁堛€佽繘绋嬪穿婧冩仮澶嶅拰鍗歌浇娓呯悊銆?
