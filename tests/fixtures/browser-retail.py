"""Exercise the real Skill retail -> parameterSet -> finish-order contract against a fake API only."""
import json, sys, tempfile
from pathlib import Path
skill, project, base_url = map(str, sys.argv[1:4])
sys.path.insert(0, str(Path(skill)/'scripts'))
import weidian_price as w
project = Path(project)
items=[]
for index, (item_id, sku_id, profit) in enumerate([('1001','11','32.00'),('1001','12','0.37'),('1002','21','12.34')]):
    items.append(dict(status='ready',sheetNo='FIXTURE',itemCode=f'CODE{index}',itemTitle=f'Item {item_id}',wholesalePrice='50.00',retailPrice='88.00',profit=profit,itemId=item_id,skuId=sku_id,skuName=f'Size {sku_id}',stock='7'))
calls=[]
class Api:
    def call(self, method, version, params):
        calls.append(method)
        if method == 'vdian.item.get':
            return {'itemid':params['itemid'],'skus':[{'id':i['skuId'],'sku_merchant_code':i['itemCode'],'title':i['skuName'],'price':'50.00','stock':7} for i in items if i['itemId']==params['itemid']]}
        if method == 'vdian.item.sku.update': return {}
        raise AssertionError(method)
retail=w.apply_retail_updates(dict(version=1,kind='weidian-price-plan',catalogPath=str(project/'fixture.sqlite3'),items=items),Api(),'local fixture')
assert retail['counts']['updated']==3 and calls.count('vdian.item.sku.update')==3
for i in retail['browserItems']: i['distributionUrl']=f"{base_url}/distribution/{i['itemId']}"
input_dir=project/'.pi/data/plugin.pinory-browser/workflow-inputs'
parameter_set=w.create_workflow_parameter_set(retail,directory=input_dir)
run=Path(tempfile.mkdtemp(prefix='weidian-price-FIXTURE-'))
(run/'retail.json').write_text(json.dumps(retail),encoding='utf8')
print(json.dumps(dict(runPath=str(run),parameterSetId=parameter_set,retailCalls=calls,items=retail['browserItems'])))
