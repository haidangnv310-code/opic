/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as XLSX from 'xlsx';
import { parseExcelWorkbookBuffer } from './excelEngine';
import { QuestionRecord } from '../src/types/opic';
import { buildLabPracticeBankSheetRows } from './labPracticeBank';

let cachedLegacyLookup: Map<string, QuestionRecord> | null = null;

/**
 * Private server-only lookup for reconstructing historical IndexedDB sessions created
 * prior to switching Full_Question_list.xlsx to the 275-question original JSON bank.
 * NEVER exposed as the active question bank or used to generate new exams.
 */
export function getLegacySyntheticQuestionLookup(): Map<string, QuestionRecord> {
  if (cachedLegacyLookup) {
    return cachedLegacyLookup;
  }

  const rows: any[][] = [['Type', 'Topic', 'Question types', 'Question']];

  const comboTopicsData = [
    {
      topic: 'Housing & Home',
      questions: [
        { type: 'Description (1m)', text: 'Can you describe your home to me? What does it look like, and what is your favorite room?' },
        { type: 'Routine (1m30s)', text: 'What do you usually do at home on weekends? Tell me about your typical routine from morning until night.' },
        { type: 'Comparison (1m30s - 2m)', text: 'Compare the home you lived in during your childhood to the home you live in now. What are the key differences between them?' },
        { type: 'Past Experience (2m)', text: 'Tell me about an unexpected problem or maintenance issue you experienced at home. What happened, and how did you resolve it?' },
      ],
    },
    {
      topic: 'Neighborhood',
      questions: [
        { type: 'Description (1m)', text: 'Describe the neighborhood where you currently live. What kinds of facilities or places are around your home?' },
        { type: 'Routine (1m30s)', text: 'Tell me about the things you usually do in your neighborhood. Where do you like to hang out?' },
        { type: 'Comparison (2m)', text: 'How has your neighborhood changed over the past five to ten years? Compare what it was like in the past to how it is today.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable event or incident that happened in your neighborhood. When did it happen and what was the outcome?' },
      ],
    },
    {
      topic: 'Friends & People',
      questions: [
        { type: 'Description (1m)', text: 'Tell me about your best friend. What does he or she look like, and what kind of personality do they have?' },
        { type: 'Routine (1m30s)', text: 'How often do you meet your friends, and what activities do you typically enjoy doing together?' },
        { type: 'Past Experience (1m30s - 2m)', text: 'Think back to how you first met your closest friend. Tell me all the details about your first encounter.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable trip or gathering you had with your friends in the past. What made that day unforgettable?' },
      ],
    },
    {
      topic: 'Coffee Shops & Cafes',
      questions: [
        { type: 'Description (1m)', text: 'What does your favorite coffee shop look like? Where is it located and what kind of atmosphere does it have?' },
        { type: 'Routine (1m30s)', text: 'When you go to a cafe, what do you usually order, and what do you do while sitting there?' },
        { type: 'Comparison (2m)', text: 'Compare cafes in your country today with those from your childhood. How have people’s cafe habits changed over time?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable or unusual incident that occurred while you were at a cafe. What happened and how did you feel?' },
      ],
    },
    {
      topic: 'Restaurants & Dining Out',
      questions: [
        { type: 'Description (1m)', text: 'Describe a restaurant that you frequently visit. What kind of food do they serve and why do you like it?' },
        { type: 'Routine (1m30s)', text: 'Walk me through a typical dining experience when you eat out with your family or friends.' },
        { type: 'Comparison (1m30s - 2m)', text: 'Compare your favorite local restaurant with an international cuisine restaurant. What are the differences in flavor and atmosphere?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when you had a disappointing or memorable dining experience at a restaurant. What went wrong or what made it special?' },
      ],
    },
    {
      topic: 'Music & Listening Habits',
      questions: [
        { type: 'Preference (1m)', text: 'What genres of music do you like listening to? Who are your favorite singers or musicians?' },
        { type: 'Routine (1m30s)', text: 'When and where do you usually listen to music? What devices or apps do you use?' },
        { type: 'Comparison (2m)', text: 'How has the way people listen to music changed between the past and today? Compare physical media to modern streaming.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a live music concert or performance you attended in the past. Describe the atmosphere and how you enjoyed it.' },
      ],
    },
    {
      topic: 'Movies & Cinema',
      questions: [
        { type: 'Preference (1m)', text: 'What kinds of movies do you enjoy watching? Tell me about your favorite actors or genres.' },
        { type: 'Routine (1m30s)', text: 'Describe what you typically do when you go to the movie theater, from buying tickets to after the movie ends.' },
        { type: 'Comparison (1m30s - 2m)', text: 'Compare watching movies at a cinema theater with watching movies at home via streaming platforms. What are the pros and cons?' },
        { type: 'Past Experience (2m)', text: 'Tell me about the most memorable movie you watched recently. What was the storyline and why did it leave a strong impression on you?' },
      ],
    },
    {
      topic: 'Parks & Outdoor Walking',
      questions: [
        { type: 'Description (1m)', text: 'Describe a park that you enjoy going to. What features and amenities does it have?' },
        { type: 'Routine (1m30s)', text: 'What activities do you typically do when you visit a park? Who do you go with?' },
        { type: 'Comparison (2m)', text: 'Compare parks in your country today with those in the past. Have public park facilities improved over time?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable or unexpected incident that took place while you were walking or relaxing in a park.' },
      ],
    },
    {
      topic: 'Travel & Vacations',
      questions: [
        { type: 'Description (1m)', text: 'Describe a city or travel destination you visited recently. What stood out to you the most?' },
        { type: 'Routine (1m30s)', text: 'What do you usually pack and prepare before heading out on a trip or vacation?' },
        { type: 'Comparison (2m)', text: 'Compare traveling domestically in your own country to traveling abroad to a foreign country. What are the differences?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable travel experience where things did not go as planned. What happened, and how did you handle the situation?' },
      ],
    },
    {
      topic: 'Technology & Smartphones',
      questions: [
        { type: 'Description (1m)', text: 'What model of smartphone or computer do you use? What features do you find most useful on a daily basis?' },
        { type: 'Routine (1m30s)', text: 'Describe how you use technology and apps throughout a normal day from morning to evening.' },
        { type: 'Comparison (1m30s - 2m)', text: 'Compare how people communicated before smartphones were invented with how we communicate today. What has changed?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when your electronic device malfunctioned or broke down at an important moment. How did you deal with it?' },
      ],
    },
    {
      topic: 'Free Time & Weekends',
      questions: [
        { type: 'Routine (1m)', text: 'What do you typically like to do during your free time on weekends?' },
        { type: 'Description (1m30s)', text: 'Describe your favorite hobby or leisure activity. When did you first get into it?' },
        { type: 'Comparison (2m)', text: 'Compare what you used to do on weekends when you were younger to what you do nowadays.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a special weekend where you did something truly memorable or out of the ordinary.' },
      ],
    },
    {
      topic: 'Public Transportation',
      questions: [
        { type: 'Description (1m)', text: 'What public transportation systems exist in your city? Describe the buses, trains, or subways available.' },
        { type: 'Routine (1m30s)', text: 'What mode of transportation do you usually take to commute to school or work? Describe your daily journey.' },
        { type: 'Comparison (2m)', text: 'Compare public transit options in your city today with how they were several years ago. Have they become more convenient?' },
        { type: 'Past Experience (2m)', text: 'Tell me about an unexpected delay or problem you experienced while taking public transit. What was the situation?' },
      ],
    },
    {
      topic: 'Weather & Seasons',
      questions: [
        { type: 'Description (1m)', text: 'Describe the weather patterns and seasons in your country throughout the year.' },
        { type: 'Preference (1m30s)', text: 'Which season is your favorite, and what activities do you like doing during that season?' },
        { type: 'Comparison (2m)', text: 'Compare the weather in summer to the weather in winter in your region. How do your clothing and lifestyle change?' },
        { type: 'Past Experience (2m)', text: 'Tell me about an experience when extreme weather, like heavy rain or a severe storm, disrupted your plans.' },
      ],
    },
    {
      topic: 'Shopping & Malls',
      questions: [
        { type: 'Description (1m)', text: 'Describe a shopping mall or supermarket where you frequently shop. What does it look like?' },
        { type: 'Routine (1m30s)', text: 'Tell me about your shopping habits. How often do you go shopping and what items do you buy most often?' },
        { type: 'Comparison (1m30s - 2m)', text: 'Compare shopping online with shopping in brick-and-mortar retail stores. What are the advantages of each?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable purchase you made in the past. What did you buy and why was it special?' },
      ],
    },
    {
      topic: 'Exercise & Fitness',
      questions: [
        { type: 'Description (1m)', text: 'What kind of sports or physical exercise do you do to stay healthy and fit?' },
        { type: 'Routine (1m30s)', text: 'Describe your typical workout routine. Where do you exercise and how long do you usually spend?' },
        { type: 'Comparison (2m)', text: 'Compare people’s attitudes toward health and fitness in the past with their attitudes today.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable workout, sports match, or physical challenge you took part in.' },
      ],
    },
    {
      topic: 'Cooking & Food Preparation',
      questions: [
        { type: 'Description (1m)', text: 'Describe your kitchen and the cooking tools or appliances you use most frequently.' },
        { type: 'Routine (1m30s)', text: 'Tell me about a dish you know how to cook well. Walk me through the steps to prepare it.' },
        { type: 'Comparison (2m)', text: 'Compare home-cooked meals with takeout or dining at restaurants. What are the pros and cons of each?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when you cooked for guests or family and an unexpected problem happened.' },
      ],
    },
    {
      topic: 'Banking & Financial Habits',
      questions: [
        { type: 'Description (1m)', text: 'Describe a bank branch you usually visit. What does it look like inside?' },
        { type: 'Routine (1m30s)', text: 'What banking tasks do you typically carry out, and do you use mobile banking apps?' },
        { type: 'Comparison (2m)', text: 'Compare visiting a bank branch in person in the past with modern online mobile banking today.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when you encountered an issue with your bank account, credit card, or an ATM.' },
      ],
    },
    {
      topic: 'Recycling & Environment',
      questions: [
        { type: 'Description (1m)', text: 'Describe the recycling facilities or bins located near your apartment or house.' },
        { type: 'Routine (1m30s)', text: 'What steps do you and your family take to sort trash and recycle household waste?' },
        { type: 'Comparison (2m)', text: 'Compare public awareness of environmental issues today to ten years ago in your country.' },
        { type: 'Past Experience (2m)', text: 'Tell me about an environmental campaign or neighborhood cleanup project you observed or joined.' },
      ],
    },
    {
      topic: 'Workplace & Office',
      questions: [
        { type: 'Description (1m)', text: 'Describe your current workplace or office. What does your desk and work area look like?' },
        { type: 'Routine (1m30s)', text: 'Walk me through a typical workday from when you arrive at your office until you clock out.' },
        { type: 'Comparison (2m)', text: 'Compare working in an office with working remotely from home. What are the key differences?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable project or challenging situation you had to overcome at work.' },
      ],
    },
    {
      topic: 'School & University',
      questions: [
        { type: 'Description (1m)', text: 'Describe the school or university campus you attend or previously attended.' },
        { type: 'Routine (1m30s)', text: 'What is a typical day like for a student in your school? What classes do you take?' },
        { type: 'Comparison (2m)', text: 'Compare the education system in your country in the past with the modern technology-aided system today.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable exam, school event, or teacher that had a big influence on you.' },
      ],
    },
    {
      topic: 'Furniture & Appliances',
      questions: [
        { type: 'Description (1m)', text: 'Describe the piece of furniture in your room that you cherish or use the most.' },
        { type: 'Routine (1m30s)', text: 'Tell me about how you keep your furniture clean and maintained in good condition.' },
        { type: 'Comparison (2m)', text: 'Compare traditional wooden furniture with modern minimalist furniture.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when you bought a new piece of furniture or appliance for your home.' },
      ],
    },
    {
      topic: 'Holidays & Celebrations',
      questions: [
        { type: 'Description (1m)', text: 'Describe the most important national holiday celebrated in your country.' },
        { type: 'Routine (1m30s)', text: 'What traditional foods do people eat and what customs do they follow during this holiday?' },
        { type: 'Comparison (2m)', text: 'Compare how holidays were celebrated in your grandparents’ generation to how young people celebrate now.' },
        { type: 'Past Experience (2m)', text: 'Tell me about an unforgettable holiday or New Year celebration you had recently.' },
      ],
    },
    {
      topic: 'Geography & Cities',
      questions: [
        { type: 'Description (1m)', text: 'Describe the geography and natural landscape of your home country.' },
        { type: 'Routine (1m30s)', text: 'What do tourists usually do when they visit major cities in your country?' },
        { type: 'Comparison (2m)', text: 'Compare the capital city of your country to a coastal or rural town.' },
        { type: 'Past Experience (2m)', text: 'Tell me about your first trip to another city or province in your country.' },
      ],
    },
    {
      topic: 'Fashion & Clothing',
      questions: [
        { type: 'Description (1m)', text: 'Describe what style of clothes you prefer wearing on regular workdays or weekends.' },
        { type: 'Routine (1m30s)', text: 'How do you decide what to wear each morning, and where do you usually shop for clothes?' },
        { type: 'Comparison (2m)', text: 'Compare fashion trends in your country today with those from your childhood years.' },
        { type: 'Past Experience (2m)', text: 'Tell me about an occasion when you needed to dress up in formal attire for a special event.' },
      ],
    },
    {
      topic: 'Internet & Social Media',
      questions: [
        { type: 'Description (1m)', text: 'What websites or social media platforms do you browse most frequently?' },
        { type: 'Routine (1m30s)', text: 'Describe how you use the internet on a regular day for work, study, or entertainment.' },
        { type: 'Comparison (2m)', text: 'Compare how people found information before the internet to how we search for answers today.' },
        { type: 'Past Experience (2m)', text: 'Tell me about an interesting or unexpected piece of news you discovered online recently.' },
      ],
    },
    {
      topic: 'Health & Medical Care',
      questions: [
        { type: 'Description (1m)', text: 'Describe a local clinic or hospital in your community that you visit when you feel unwell.' },
        { type: 'Routine (1m30s)', text: 'What daily habits or precautions do you maintain to prevent sickness and stay healthy?' },
        { type: 'Comparison (2m)', text: 'Compare medical care and healthcare awareness today with what it was like years ago.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a time when you caught a cold or had an injury. How did you recover?' },
      ],
    },
    {
      topic: 'Pets & Animals',
      questions: [
        { type: 'Description (1m)', text: 'Do you or someone you know have a pet? Describe that pet and its appearance.' },
        { type: 'Routine (1m30s)', text: 'What daily tasks are involved in caring for a pet, such as feeding and walking?' },
        { type: 'Comparison (2m)', text: 'Compare keeping a dog as a pet with keeping a cat. What are the differences?' },
        { type: 'Past Experience (2m)', text: 'Tell me about a funny or memorable incident involving an animal or pet.' },
      ],
    },
    {
      topic: 'Hotels & Accommodation',
      questions: [
        { type: 'Description (1m)', text: 'Describe a hotel or resort where you recently stayed during a vacation.' },
        { type: 'Routine (1m30s)', text: 'What amenities do you check first when booking accommodation, and what is your check-in routine?' },
        { type: 'Comparison (2m)', text: 'Compare staying at a luxury hotel with staying at a homestay or rental apartment.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a problem or pleasant surprise you encountered at a hotel.' },
      ],
    },
    {
      topic: 'Reading & Books',
      questions: [
        { type: 'Description (1m)', text: 'What genre of books or articles do you like reading the most?' },
        { type: 'Routine (1m30s)', text: 'When and where do you usually find time to read during your week?' },
        { type: 'Comparison (2m)', text: 'Compare reading printed paper books with reading e-books on a digital screen.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a book that made a lasting impression on your worldview.' },
      ],
    },
    {
      topic: 'Appointments & Scheduling',
      questions: [
        { type: 'Routine (1m)', text: 'How do you keep track of your daily appointments and schedule?' },
        { type: 'Description (1m30s)', text: 'Describe what kinds of appointments you have in a typical month.' },
        { type: 'Comparison (2m)', text: 'Compare paper planners with modern calendar smartphone apps for managing schedules.' },
        { type: 'Past Experience (2m)', text: 'Tell me about an instance when you were late for an important appointment or meeting.' },
      ],
    },
    {
      topic: 'Hobbies & Crafts',
      questions: [
        { type: 'Description (1m)', text: 'What creative hobby or craft do you enjoy doing in your spare time?' },
        { type: 'Routine (1m30s)', text: 'How do you practice this hobby, and what materials or tools do you need?' },
        { type: 'Comparison (2m)', text: 'Compare popular hobbies of young people today with those of older generations.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a project or creation you completed recently that you felt proud of.' },
      ],
    },
    {
      topic: 'Gardening & Plants',
      questions: [
        { type: 'Description (1m)', text: 'Do you have any plants at home or in your garden? Describe them.' },
        { type: 'Routine (1m30s)', text: 'What do you do regularly to water and care for indoor plants or flowers?' },
        { type: 'Comparison (2m)', text: 'Compare having natural plants in an apartment with having artificial decorative plants.' },
        { type: 'Past Experience (2m)', text: 'Tell me about your experience growing a plant from seeds or tending to a garden.' },
      ],
    },
    {
      topic: 'Family & Relatives',
      questions: [
        { type: 'Description (1m)', text: 'Tell me about the members of your family and who you are closest with.' },
        { type: 'Routine (1m30s)', text: 'What activities does your family typically enjoy doing together on holidays?' },
        { type: 'Comparison (2m)', text: 'Compare the relationship dynamics in traditional extended families with modern nuclear families.' },
        { type: 'Past Experience (2m)', text: 'Tell me about a memorable family reunion or celebration that brought everyone together.' },
      ],
    },
  ];

  for (const topicData of comboTopicsData) {
    for (const q of topicData.questions) {
      rows.push(['Combo', topicData.topic, q.type, q.text]);
    }
  }

  const rolePlaySets = [
    {
      topic: 'RP: Furniture Store',
      questions: [
        {
          type: 'Role Play - Asking Questions (1m30s)',
          text: 'I’d like to give you a situation and ask you to act it out. You want to buy a new sofa for your living room. Call a furniture store and ask three or four questions to get details about the sofa, prices, and delivery options.',
        },
        {
          type: 'Role Play - Giving Solutions (1m30s - 2m)',
          text: 'The sofa you ordered has arrived at your house, but it has a noticeable tear on the fabric and the color is completely wrong. Call the furniture store, explain the situation, and offer two to three alternatives to resolve this problem.',
        },
        {
          type: 'Role Play - Related Experience (2m)',
          text: 'Have you ever received a damaged or incorrect product that you purchased? Tell me about that experience from beginning to end. What happened and how was the issue finally resolved?',
        },
      ],
    },
    {
      topic: 'RP: Travel Agency & Vacation',
      questions: [
        {
          type: 'Role Play - Asking Questions (1m30s)',
          text: 'You are planning a vacation trip with your family. Call a travel agency and ask three to four questions to find out about tour packages, hotel accommodation, and flight schedules.',
        },
        {
          type: 'Role Play - Giving Solutions (1m30s - 2m)',
          text: 'Due to an urgent personal matter, you cannot go on the trip you booked for next week. Call the travel agency, explain your problem, and suggest two to three options to reschedule or modify your booking.',
        },
        {
          type: 'Role Play - Related Experience (2m)',
          text: 'Have you ever had to change, cancel, or reschedule travel plans at the last minute? What caused the disruption, and what steps did you take to manage the situation?',
        },
      ],
    },
    {
      topic: 'RP: Hotel Reservation',
      questions: [
        {
          type: 'Role Play - Asking Questions (1m30s)',
          text: 'You want to reserve a room at a hotel for an upcoming conference. Call the hotel front desk and ask three to four questions about room availability, check-in time, and breakfast amenities.',
        },
        {
          type: 'Role Play - Giving Solutions (1m30s - 2m)',
          text: 'When you arrive at the hotel to check in, the front desk clerk informs you that your reservation was accidentally cancelled and no rooms are available. Explain your situation and offer two to three solutions to solve this predicament.',
        },
        {
          type: 'Role Play - Related Experience (2m)',
          text: 'Tell me about a memorable problem you experienced while checking into or staying at a hotel. What went wrong and how did the hotel staff handle your complaint?',
        },
      ],
    },
    {
      topic: 'RP: Car Rental & Breakdown',
      questions: [
        {
          type: 'Role Play - Asking Questions (1m30s)',
          text: 'You need to rent a car for a business trip this weekend. Call a car rental company and ask three or four questions regarding vehicle models, daily insurance rates, and return policies.',
        },
        {
          type: 'Role Play - Giving Solutions (1m30s - 2m)',
          text: 'While driving the rental car on the highway, you hear strange engine noises and the car suddenly breaks down. Call the rental company helpline, describe the emergency, and offer two to three alternatives to proceed.',
        },
        {
          type: 'Role Play - Related Experience (2m)',
          text: 'Tell me about an experience when a vehicle you were driving or riding broke down unexpectedly. What happened, where were you, and how did you get help?',
        },
      ],
    },
  ];

  for (const rpSet of rolePlaySets) {
    for (const q of rpSet.questions) {
      rows.push(['Role Play', rpSet.topic, q.type, q.text]);
    }
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'QuestionBank');
  const labRows = buildLabPracticeBankSheetRows();
  const wsLab = XLSX.utils.aoa_to_sheet(labRows);
  XLSX.utils.book_append_sheet(wb, wsLab, 'Lab_Practice_Bank');

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const legacyParsed = parseExcelWorkbookBuffer(buf, 'Full_Question_list.xlsx');
  cachedLegacyLookup = new Map(legacyParsed.allQuestions.map((q) => [q.id, q]));
  return cachedLegacyLookup;
}
