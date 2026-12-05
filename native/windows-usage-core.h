// Small platform-independent pieces shared by the Windows sampler and its tests.
#pragma once
#include <algorithm>
#include <cstdint>
#include <map>
#include <string>
namespace ChronicleUsage {
struct Command { std::string name; int titles = -1, idle = -1; };
inline bool ParseCommand(const std::string& line, Command& out) {
  if (line.size() > 4096) return false;
  size_t p = 0; std::map<std::string, std::string> fields; std::map<std::string, char> types;
  auto ws = [&] { while (p < line.size() && (line[p]==' ' || line[p]=='\t' || line[p]=='\r' || line[p]=='\n')) ++p; };
  auto quoted = [&](std::string& s) {
    if (p >= line.size() || line[p++] != '"') return false;
    while (p < line.size() && line[p]!='"') {
      // Commands have ASCII protocol names, never free text or escaping.
      unsigned char c = line[p++]; if (c < 32 || c > 126 || c == '\\') return false; s += char(c);
    }
    return p < line.size() && line[p++] == '"';
  };
  ws(); if (p>=line.size() || line[p++]!='{') return false;
  ws(); while (p < line.size() && line[p]!='}') {
    std::string key, value; if (!quoted(key)) return false; ws();
    if (p>=line.size() || line[p++]!=':') return false; ws();
    char type='n';
    if (p<line.size() && line[p]=='"') { if (!quoted(value)) return false; type='s'; }
    else { size_t start=p; while(p<line.size() && ((line[p]>='0'&&line[p]<='9')||(line[p]>='a'&&line[p]<='z'))) ++p; value=line.substr(start,p-start); if(value=="true"||value=="false")type='b'; }
    if(value.empty() || fields.count(key)) return false; fields[key]=value; types[key]=type; ws();
    if(p<line.size() && line[p]==',') {++p;ws();if(p>=line.size()||line[p]=='}')return false;} else break;
  }
  if(p>=line.size() || line[p++]!='}')return false;ws();if(p!=line.size())return false;
  if(!fields.count("command")||types["command"]!='s')return false;
  Command c;c.name=fields["command"];
  if(c.name!="configure"&&c.name!="sample"&&c.name!="stop"&&c.name!="request-title-permission")return false;
  for(const auto& kv:fields){
    if(kv.first=="command")continue;
    if(kv.first=="captureTitles"||kv.first=="locked") {
      if(types[kv.first]!='b'||(kv.second!="true"&&kv.second!="false"))return false;
      if(kv.first=="captureTitles")c.titles=kv.second=="true"?1:0;
    } else if(kv.first=="idleThreshold") {
      if(types[kv.first]!='n'||kv.second.size()>4||!std::all_of(kv.second.begin(),kv.second.end(),[](char x){return x>='0'&&x<='9';}))return false;
      c.idle=0;for(char x:kv.second)c.idle=c.idle*10+x-'0';c.idle=std::max(30,std::min(3600,c.idle));
    } else return false;
  }
  out=c;return true;
}
inline std::string JSONString(const std::string& value) {
  static const char hex[]="0123456789abcdef";std::string out="\"";
  for(unsigned char c:value){if(c=='"'||c=='\\'){out+='\\';out+=char(c);}else if(c<32){out+="\\u00";out+=hex[c>>4];out+=hex[c&15];}else out+=char(c);}return out+'"';
}
struct State {
  bool captureTitles=false, locked=false, lockKnown=false, sleeping=false, disconnected=false;
  int display=-1, idleThreshold=180;
  void configure(const Command& c){if(c.titles>=0)captureTitles=c.titles==1;if(c.idle>=0)idleThreshold=c.idle;}
  bool mayReadApplication() const{return !locked&&!sleeping&&!disconnected&&display!=0;}
  bool mayReadTitle(double idle) const{return captureTitles&&mayReadApplication()&&idle>=0&&idle<idleThreshold;}
  const char* displayName()const{return display==0?"off":display>0?"on":"unknown";}
};
inline uint32_t IdleMillis(uint32_t now,uint32_t last){return now-last;} // documented DWORD tick rollover
}
