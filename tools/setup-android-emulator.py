#!/usr/bin/env python3
"""Prepare an isolated, checksum-verified official ARM64 Android QA emulator."""
from pathlib import Path
import concurrent.futures,hashlib,json,os,subprocess,urllib.request,xml.etree.ElementTree as ET
ROOT=Path(__file__).resolve().parent.parent; BASE=ROOT/'.mac-build/android-tools';SDK=BASE/'sdk'
def digest(path,algorithm):
 h=hashlib.new(algorithm)
 with path.open('rb') as f:
  for block in iter(lambda:f.read(8*1024*1024),b''):h.update(block)
 return h.hexdigest()
def install(job):
 url,name,checksum,target=job;archive=BASE/name
 if not archive.exists() or digest(archive,'sha1')!=checksum:
  partial=archive.with_suffix('.download')
  subprocess.run(['curl','--fail','-L','--silent','--show-error','--retry','2','--max-time','600','--connect-timeout','30','-o',str(partial),url],check=True)
  if digest(partial,'sha1')!=checksum:raise RuntimeError('Official checksum mismatch: '+name)
  partial.replace(archive)
 target.mkdir(parents=True,exist_ok=True)
 subprocess.run(['ditto','-x','-k',str(archive),str(target)],check=True)
 print('Verified and extracted '+name,flush=True)
 return {'url':url,'archive':str(archive),'sha1':checksum,'sha256':digest(archive,'sha256')}
def main():
 for filename,url in [('emulator-repo-3.xml','https://dl.google.com/android/repository/repository2-3.xml'),('sys-img-repo.xml','https://dl.google.com/android/repository/sys-img/android/sys-img2-1.xml')]:
  if not (BASE/filename).exists():(BASE/filename).write_bytes(urllib.request.urlopen(url,timeout=30).read())
 config=json.loads((BASE/'build-toolchain.json').read_text());env=os.environ.copy();env['JAVA_HOME']=config['jdk'];env['ANDROID_SDK_ROOT']=str(SDK);env['ANDROID_HOME']=str(SDK);env['ANDROID_USER_HOME']=str(BASE/'android-user');env['ANDROID_AVD_HOME']=str(BASE/'avd');env['PATH']=str(Path(config['jdk'])/'bin')+os.pathsep+env.get('PATH','')
 for folder in ['android-user','avd']:(BASE/folder).mkdir(exist_ok=True)
 repo=ET.fromstring((BASE/'emulator-repo-3.xml').read_bytes());package=next(p for p in repo.findall('remotePackage') if p.get('path')=='emulator' and p.find('channelRef').get('ref')=='channel-0');archive=next(a for a in package.findall('./archives/archive') if a.findtext('host-os')=='macosx' and a.findtext('host-arch')=='aarch64')
 jobs=[('https://dl.google.com/android/repository/'+archive.findtext('complete/url'),'emulator-arm64.zip',archive.findtext('complete/checksum'),SDK)]
 repo=ET.fromstring((BASE/'sys-img-repo.xml').read_bytes());package=next(p for p in repo.findall('remotePackage') if p.get('path')=='system-images;android-34;default;arm64-v8a');archive=package.find('./archives/archive');jobs.append(('https://dl.google.com/android/repository/sys-img/android/'+archive.findtext('complete/url'),'system-image-34-arm64.zip',archive.findtext('complete/checksum'),SDK/'system-images/android-34/default'))
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:downloads=list(pool.map(install,jobs))
 # Command-line tools need local package metadata for manually verified archives.
 properties=dict(line.split('=',1) for line in (SDK/'emulator/source.properties').read_text().splitlines() if '=' in line)
 revision=properties['Pkg.Revision'].split('.')
 revision_xml=''.join('<'+key+'>'+value+'</'+key+'>' for key,value in zip(['major','minor','micro'],revision))
 (SDK/'emulator/package.xml').write_text('<?xml version="1.0" encoding="UTF-8"?><ns2:repository xmlns:ns2="http://schemas.android.com/repository/android/common/02" xmlns:ns3="http://schemas.android.com/repository/android/generic/02" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><localPackage path="emulator" obsolete="false"><type-details xsi:type="ns3:genericDetailsType"/><revision>'+revision_xml+'</revision><display-name>Android Emulator</display-name></localPackage></ns2:repository>')
 subprocess.run([str(SDK/'emulator/emulator'),'-accel-check'],env=env,check=True)
 name='Chronicle_QA_API34';path=BASE/'avd'/f'{name}.avd'
 if not path.exists():subprocess.run([str(SDK/'cmdline-tools/13.0/bin/avdmanager'),'create','avd','--force','--name',name,'--package','system-images;android-34;default;arm64-v8a','--path',str(path),'--device','pixel_6'],input='no\n',text=True,env=env,check=True)
 ini=path/'config.ini';settings={line.split('=',1)[0]:line.split('=',1)[1] for line in ini.read_text().splitlines() if '=' in line};settings.update({'hw.ramSize':'2048','hw.lcd.width':'1080','hw.lcd.height':'2400','hw.lcd.density':'420','showDeviceFrame':'no','disk.dataPartition.size':'4G','hw.keyboard':'yes'})
 ini.write_text('\n'.join(k+'='+v for k,v in settings.items())+'\n')
 report={'avd_name':name,'avd_path':str(path),'environment':{key:env[key] for key in ['JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','ANDROID_USER_HOME','ANDROID_AVD_HOME']},'downloads':downloads};(BASE/'emulator-toolchain.json').write_text(json.dumps(report,indent=2));print('Isolated Android emulator prepared.',flush=True)
if __name__=='__main__':main()
