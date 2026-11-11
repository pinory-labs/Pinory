import React from 'react';
import type {Item} from './bridge';
export default function Summary({items}:{items:Item[]}){return <section><h2>统计</h2><p>共 {items.length} 项，已完成 {items.filter(item=>item.done).length} 项</p></section>;}
