-- Works the Mac's own print and save dialogs. See dialogs.mjs.
-- Usage: osascript mac-dialogs.applescript wait-print | wait-save | print <folder> <name> | save <folder> <name>
property seen : ""

on run argv
	set what to item 1 of argv
	tell application "System Events"
		set frontmost of (first process whose bundle identifier is "com.webuiclient.app") to true
	end tell
	if what is "wait-print" then
		findButton("Print")
	else if what is "wait-save" then
		findButton("Save")
	else
		if what is "print" then
			openSaveAsPdf()
			findButton("Save")
		end if
		saveAs(item 2 of argv, item 3 of argv)
	end if
end run

-- The name goes first: going to a folder keeps it, and the dialog adds ".pdf" by itself.
on saveAs(folder_, name_)
	delay 1
	tell application "System Events"
		keystroke "a" using command down
		keystroke name_
		delay 0.5
		keystroke "g" using {command down, shift down} -- Takes a path in any save dialog.
		delay 1.5
		keystroke "a" using command down
		keystroke folder_
		delay 1
		key code 36
		delay 1.5
	end tell
	set button_ to findButton("Save")
	tell application "System Events" to click button_
end saveAs

-- The button with this name, in whichever window or sheet has it.
on findButton(name_)
	repeat 40 times
		set seen to ""
		tell application "System Events"
			repeat with w in windows of (first process whose bundle identifier is "com.webuiclient.app")
				try
					repeat with e in (entire contents of w)
						try
							set role_ to role of e
							if role_ is in {"AXButton", "AXMenuButton", "AXPopUpButton", "AXSheet", "AXTextField"} then
								set called to ""
								try
									set called to name of e as text
								end try
								if role_ is "AXButton" and called is name_ then return contents of e
								set seen to seen & role_ & " " & called & "; "
							end if
						end try
					end repeat
				end try
			end repeat
		end tell
		delay 0.5
	end repeat
	error "No button " & name_ & ". There are: " & seen
end findButton

on openSaveAsPdf()
	tell application "System Events"
		repeat with w in windows of (first process whose bundle identifier is "com.webuiclient.app")
			repeat with e in (entire contents of w)
				set isMenu to false
				try
					set isMenu to (role of e is "AXMenuButton")
				end try
				if isMenu then
					click e
					delay 1
					-- On some versions a click saves right away, and only the arrow next to it has the menu.
					if not (exists menu 1 of e) then return
					set names_ to name of menu items of menu 1 of e
					repeat with m in menu items of menu 1 of e
						if (name of m as text) starts with "Save as PDF" then
							click m
							return
						end if
					end repeat
					key code 53
					set seen to names_ as text
				end if
			end repeat
		end repeat
	end tell
	error "No Save as PDF. There are: " & seen
end openSaveAsPdf
