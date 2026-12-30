-- Works the Mac's own print and save dialogs. See dialogs.mjs.
on run argv
	set what to item 1 of argv
	tell application "System Events"
		set app_ to first process whose bundle identifier is "com.webuiclient.app"
		set frontmost of app_ to true
		if what is "wait-print" then
			my found(app_, "Print")
		else if what is "wait-save" then
			my found(app_, "Save")
		else
			if what is "print" then
				my openSaveAsPdf(app_)
				my found(app_, "Save")
			end if
			delay 1
			-- Command-Shift-G takes a whole path in any save dialog. The name goes last, because going to a folder keeps it.
			set file_ to POSIX path of (item 2 of argv)
			set folder_ to do shell script "dirname " & quoted form of file_
			set name_ to do shell script "basename " & quoted form of file_ & " .pdf"
			keystroke "a" using command down
			keystroke name_
			delay 0.5
			keystroke "g" using {command down, shift down}
			delay 1.5
			keystroke folder_
			delay 1
			key code 36
			delay 1.5
			click (my found(app_, "Save"))
		end if
	end tell
end run

-- The button with this name, in whichever sheet or window has it.
on found(app_, name_)
	tell application "System Events"
		repeat 60 times
			repeat with w in windows of app_
				try
					set all_ to entire contents of w
					repeat with e in all_
						try
							if role of e is "AXButton" and name of e is name_ then return contents of e
						end try
					end repeat
				end try
			end repeat
			delay 0.5
		end repeat
	end tell
	error "No button " & name_
end found

on openSaveAsPdf(app_)
	tell application "System Events"
		repeat with w in windows of app_
			repeat with e in (entire contents of w)
				try
					if role of e is "AXMenuButton" then
						click e
						delay 1
						repeat with m in menu items of menu 1 of e
							if name of m starts with "Save as PDF" then
								click m
								return
							end if
						end repeat
						key code 53
					end if
				end try
			end repeat
		end repeat
	end tell
	error "No Save as PDF"
end openSaveAsPdf
