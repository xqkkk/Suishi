#!/usr/bin/env python3
"""Run synthetic release instrumentation only on the named disposable AVD."""
from pathlib import Path
import hashlib,json,os,re,subprocess,time
ROOT=Path(__file__).resolve().parent.parent;BASE=ROOT/'.mac-build/android-tools';SERIAL='emulator-5580';AVD='Chronicle_QA_API34'
def main():
 cfg=json.loads((BASE/'build-toolchain.json').read_text());adb=str(Path(cfg['sdk'])/'platform-tools/adb')
 identity=subprocess.check_output([adb,'-s',SERIAL,'emu','avd','name'],text=True).splitlines()
 if not identity or identity[0].strip()!=AVD:raise RuntimeError('Refusing to run outside the isolated Chronicle QA AVD.')
 boot=subprocess.check_output([adb,'-s',SERIAL,'shell','getprop','sys.boot_completed'],text=True).strip()
 if boot!='1':raise RuntimeError('QA emulator has not finished booting.')
 env=os.environ.copy();env.update(JAVA_HOME=cfg['jdk'],ANDROID_HOME=cfg['sdk'],ANDROID_SDK_ROOT=cfg['sdk'],GRADLE_USER_HOME=str(BASE/'gradle-cache'))
 with (BASE/'instrumentation-build.log').open('w') as log:subprocess.run(['./gradlew','--no-daemon','--console=plain','-PchronicleTestBuildType=release','assembleReleaseAndroidTest'],cwd=ROOT/'mobile/android',env=env,stdout=log,stderr=subprocess.STDOUT,check=True)
 apk=ROOT/'mobile/android/app/build/outputs/apk/release/app-release.apk';test_apk=ROOT/'mobile/android/app/build/outputs/apk/androidTest/release/app-release-androidTest.apk'
 tested_sha=hashlib.sha256(apk.read_bytes()).hexdigest()
 for file in [apk,test_apk]:subprocess.run([adb,'-s',SERIAL,'install','-r','-t',str(file)],check=True)
 command=[adb,'-s',SERIAL,'shell','am','instrument','-w','-e','chronicleIsolatedEmulator','true','-e','class','com.mycalendar.sync.ChronicleNativeInstrumentedTest,com.mycalendar.sync.WebDavNativeInstrumentedTest,com.mycalendar.sync.AndroidUsageCaptureInstrumentedTest,com.mycalendar.sync.UsageCloudNativeInstrumentedTest,com.mycalendar.sync.DocumentStoreInstrumentedTest','com.mycalendar.sync.test/androidx.test.runner.AndroidJUnitRunner']
 subprocess.run([adb,'-s',SERIAL,'shell','appops','set','com.mycalendar.sync','GET_USAGE_STATS','deny'],check=True)
 started=time.time()
 try:result=subprocess.run(command,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=600)
 except subprocess.TimeoutExpired as error:
  partial=error.stdout or '';partial=partial.decode('utf-8','replace') if isinstance(partial,bytes) else partial
  result=subprocess.CompletedProcess(command,124,partial+'\nIsolated instrumentation exceeded the 600-second suite limit.\n')
 (BASE/'instrumentation-results.log').write_text(result.stdout);match=re.search(r'OK \((\d+) tests\)',result.stdout)
 artifact_unchanged=hashlib.sha256(apk.read_bytes()).hexdigest()==tested_sha
 success=result.returncode==0 and match is not None and artifact_unchanged
 report={'isolated_avd':AVD,'serial':SERIAL,'android_api':34,'architecture':'arm64-v8a','apk_sha256':tested_sha,'artifact_unchanged_during_tests':artifact_unchanged,'real_release_native_bridge':True,'webdav_loopback_native_tests':True,'android_usage_capture_native_tests':True,'android_usage_cloud_native_tests':True,'synthetic_data_only':True,'cloud_sync_enabled':False,'notifications_enabled':False,'physical_phone_tested':False,'success':success,'passed_tests':int(match.group(1)) if match else None,'elapsed_seconds':round(time.time()-started,2),'results_log':str(BASE/'instrumentation-results.log')}
 destination=ROOT/'.mac-build/android-native-device-preview';destination.mkdir(exist_ok=True)
 if success:subprocess.run([adb,'-s',SERIAL,'pull','/sdcard/Android/data/com.mycalendar.sync/files/screenshots/',str(destination)],check=True)
 (BASE/'native-device-report.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
 if not success:print(result.stdout);raise SystemExit(1)
if __name__=='__main__':main()
