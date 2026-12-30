-- Clicks "Move to Applications" in the question that the app asks when it is opened from the disk image.
tell application "System Events"
	repeat 60 times
		try
			click button "Move to Applications" of window 1 of (first process whose bundle identifier is "com.webuiclient.app")
			return
		end try
		delay 0.5
	end repeat
end tell
error "The app did not offer to move itself"
