Pod::Spec.new do |s|
  s.name           = 'AntiReelVolume'
  s.version        = '1.0.0'
  s.summary        = 'Reports volume button presses to the AntiReel app'
  s.description    = 'Observes the audio session output volume and sends onVolumeChange events to JavaScript.'
  s.license        = 'MIT'
  s.author         = 'SNAP Studios LLC'
  s.homepage       = 'https://github.com/sideswipeishacking/AntiReel'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
