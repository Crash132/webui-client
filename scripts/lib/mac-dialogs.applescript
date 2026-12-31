-- Works the Mac's own print and save dialogs. See dialogs.mjs.
-- Usage: osascript mac-dialogs.applescript wait-print | wait-save | print <folder> <name> | save <folder> <name>
property seen : ""
property steps : ""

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
	return steps
end run

-- The name goes first: going to a folder keeps it, and the dialog adds ".pdf" by itself.
on saveAs(folder_, name_)
	findButton("Save")
	typeInto("name", name_)
	tell application "System Events" to keystroke "g" using {command down, shift down} -- Takes a path in any save dialog.
	typeInto("folder", folder_)
	tell application "System Events" to key code 36
	-- While it asks for the folder, Save does nothing.
	repeat 20 times
		if fieldFor("folder") is missing value then exit repeat
		delay 0.5
	end repeat
	repeat with try_ from 1 to 3
		set button_ to findButton("Save")
		set steps to steps & "In the dialog: " & seen
		tell application "System Events" to click button_
		if closes(5) then
			set steps to steps & " Closed after Save " & try_ & "."
			return
		end if
		set steps to steps & " Still open after Save " & try_ & ". All of it: " & everything()
	end repeat
	error "The dialog doesn't close. " & steps
end saveAs

-- Types into the field that has the focus, and looks whether all of it arrived. A field that has only just opened can
-- miss the first letters.
on typeInto(what, text_)
	set holds to "no field"
	repeat with try_ from 1 to 10
		if fieldFor(what) is not missing value then
			tell application "System Events"
				keystroke "a" using command down
				keystroke text_
			end tell
			delay 0.5
			set holds to ""
			try
				tell application "System Events" to set holds to (value of my fieldFor(what)) as text
			end try
			if holds is text_ or holds is text_ & ".pdf" then return
			set steps to steps & "The " & what & " became " & holds & " at try " & try_ & ". "
		end if
		delay 0.5
	end repeat
	error "Can't type the " & what & " " & text_ & ". It has: " & holds & ". Before: " & steps & " All of it: " & everything()
end typeInto

-- The field for the name, or the one for the folder, which is in a sheet on top of the dialog.
on fieldFor(what)
	set asks to false
	set parts_ to parts()
	tell application "System Events"
		repeat with e in parts_
			try
				set role_ to role of e
				if role_ is "AXSheet" then set asks to true
				if role_ is "AXTextField" and (asks or what is "name") then return contents of e
			end try
		end repeat
	end tell
	return missing value
end fieldFor

-- Whether all dialogs close within this many seconds.
on closes(seconds_)
	repeat seconds_ * 2 times
		delay 0.5
		if (count of parts()) is 0 then return true
	end repeat
	return false
end closes

-- What the dialogs hold, also behind and after the button that was looked for, to tell what is in the way.
on everything()
	set all_ to ""
	set parts_ to parts()
	tell application "System Events"
		repeat with e in parts_
			try
				set role_ to role of e
				if role_ is in {"AXButton", "AXMenuButton", "AXPopUpButton", "AXSheet", "AXTextField", "AXComboBox", "AXStaticText"} then
					set all_ to all_ & role_
					try
						set all_ to all_ & " " & ((name of e) as text)
					end try
					try
						set all_ to all_ & " = " & ((value of e) as text)
					end try
					try
						if not (enabled of e) then set all_ to all_ & " (disabled)"
					end try
					try
						if focused of e then set all_ to all_ & " (focused)"
					end try
					set all_ to all_ & "; "
				end if
			end try
		end repeat
	end tell
	return all_
end everything

-- Everything in the app's dialogs, which are sheets on its window or windows of their own. Not what is in its window,
-- because an artifact can have a button called Print too. It has to be a list before a loop goes through it: a loop
-- over "entire contents" itself finds nothing.
on parts()
	set found_ to {}
	tell application "System Events"
		set app_ to first process whose bundle identifier is "com.webuiclient.app"
		set windows_ to windows of app_
		repeat with w in windows_
			try
				if exists sheet 1 of w then
					set all_ to entire contents of sheet 1 of w
					set found_ to found_ & all_
				else if subrole of w is not "AXStandardWindow" then
					set all_ to entire contents of w
					set found_ to found_ & all_
				else
					set seen to seen & "(window without a dialog: " & ((name of w) as text) & ") "
				end if
			on error problem
				set seen to seen & "(" & problem & ") "
			end try
		end repeat
	end tell
	return found_
end parts

-- The button with this name, in whichever window or sheet has it.
on findButton(name_)
	repeat 40 times
		set seen to ""
		set parts_ to parts()
		tell application "System Events"
			repeat with e in parts_
				try
					set role_ to role of e
					if role_ is in {"AXButton", "AXMenuButton", "AXPopUpButton", "AXSheet", "AXTextField"} then
						set called to ""
						try
							set called to (name of e) as text
						end try
						if role_ is "AXButton" and called is name_ then return contents of e
						-- The folder and the name it is about to use.
						set holds to ""
						if role_ is in {"AXPopUpButton", "AXTextField"} then
							try
								set holds to " = " & ((value of e) as text)
							end try
						end if
						set seen to seen & role_ & " " & called & holds & "; "
					end if
				end try
			end repeat
		end tell
		delay 0.5
	end repeat
	error "No button " & name_ & ". There are: " & seen & " Before: " & steps
end findButton

on openSaveAsPdf()
	set seen to ""
	set parts_ to parts()
	tell application "System Events"
		repeat with e in parts_
			set role_ to ""
			try
				set role_ to role of e
			end try
			if role_ is "AXMenuButton" then
				click e
				delay 1
				-- On some versions a click saves right away, and only the arrow next to it has the menu.
				if not (exists menu 1 of e) then
					set steps to steps & "PDF has no menu. "
					return
				end if
				set items_ to menu items of menu 1 of e
				repeat with m in items_
					set called to (name of m) as text
					set seen to seen & called & "; "
					if called starts with "Save as PDF" then
						click m
						set steps to steps & "Chose " & called & ". "
						return
					end if
				end repeat
				key code 53
			else if role_ is not "" then
				set seen to seen & role_ & "; "
			end if
		end repeat
	end tell
	error "No Save as PDF. There are: " & seen & " Before: " & steps
end openSaveAsPdf
