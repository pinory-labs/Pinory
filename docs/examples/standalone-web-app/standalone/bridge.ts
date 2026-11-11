export type Item={id:string;title:string;done:boolean};
const key='independent-checklist-v1';
export async function load():Promise<Item[]>{return JSON.parse(localStorage.getItem(key)??'[]');}
export async function save(items:Item[]):Promise<void>{localStorage.setItem(key,JSON.stringify(items));}
