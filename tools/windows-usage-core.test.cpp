#include "../native/windows-usage-core.h"
#include <cassert>
#include <iostream>
using namespace ChronicleUsage;
int main(){
 Command c;assert(ParseCommand("{\"command\":\"configure\",\"captureTitles\":true,\"locked\":false,\"idleThreshold\":60}",c));
 State s;s.configure(c);assert(s.captureTitles);assert(s.idleThreshold==60);assert(s.mayReadTitle(59));assert(!s.mayReadTitle(60));
 s.locked=true;assert(!s.mayReadTitle(0));assert(!s.mayReadApplication());s.locked=false;
 s.display=0;assert(std::string(s.displayName())=="off");assert(!s.mayReadTitle(0));s.display=2;assert(std::string(s.displayName())=="on");assert(s.mayReadTitle(0));
 s.sleeping=true;assert(!s.mayReadTitle(0));s.sleeping=false;s.disconnected=true;assert(!s.mayReadTitle(0));s.disconnected=false;
 assert(ParseCommand("{\"command\":\"configure\",\"captureTitles\":false}",c));s.configure(c);assert(!s.mayReadTitle(0));assert(s.mayReadApplication());assert(s.idleThreshold==60);
 assert(!ParseCommand("{\"command\":\"stop\",\"command\":\"sample\"}",c));assert(!ParseCommand("{\"command\":\"stop\",}",c));assert(!ParseCommand("{\"command\":\"sample\"}junk",c));assert(!ParseCommand("{\"command\":\"shell\"}",c));assert(!ParseCommand("{\"command\":\"configure\",\"captureTitles\":1}",c));assert(!ParseCommand("{\"command\":stop}",c));assert(!ParseCommand("{\"command\":\"configure\",\"captureTitles\":\"true\"}",c));assert(!ParseCommand(std::string(5000,' '),c));assert(!ParseCommand("{\"command\":\"configure\",\"idleThreshold\":1e9}",c));
 assert(ParseCommand("{\"command\":\"configure\",\"idleThreshold\":1}",c));assert(c.idle==30);assert(ParseCommand("{\"command\":\"configure\",\"idleThreshold\":9999}",c));assert(c.idle==3600);
 assert(JSONString("a\"b\\c\n\t")=="\"a\\\"b\\\\c\\u000a\\u0009\"");assert(JSONString("Synthetic UTF-8 \xe5\x90\x88")=="\"Synthetic UTF-8 \xe5\x90\x88\"");
 assert(IdleMillis(100,0xfffffff0)==116);assert(IdleMillis(1000,900)==100);
 std::cout << "Windows capture core: protocol, privacy, session/power states and tick rollover passed\n";
}
