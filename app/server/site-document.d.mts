export function mountSiteDocument(source:string,mime:string,resource:string,prefix:string):string;
export function transformDocument(source:string,mime:string,rewrite:(value:string)=>string,assetsOnly?:boolean,link?:(value:string)=>string):string;
